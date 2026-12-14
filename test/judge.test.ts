import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { claudeCodeAdapter } from '../src/adapters/claude-code/index.js';
import type { Session } from '../src/adapters/types.js';
import { detectAll } from '../src/detect/index.js';
import { auditJudgePayload } from '../src/judge/audit.js';
import { createApiTransport, createClaudeTransport, extractJson } from '../src/judge/backends.js';
import { JudgeCache } from '../src/judge/cache.js';
import {
  clusterCorrections,
  extractCorrectionCandidates,
  formatCorrectionCandidates,
} from '../src/judge/candidates.js';
import { buildEventIndex, validateCitations } from '../src/judge/citations.js';
import { formatJudgeStats, runJudge } from '../src/judge/index.js';
import type { JudgeBackend, JudgeTransport } from '../src/judge/types.js';
import { createRedactor } from '../src/redact/index.js';
import { buildCase } from '../fixtures/builders/case.js';
import { runCorrectionEval } from '../fixtures/eval/judge-eval.js';

const root = mkdtempSync(join(tmpdir(), 'strop-judge-test-'));
afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

function makeSession(id: string, turns: { actor: 'user' | 'assistant'; text: string }[]): Session {
  return {
    adapter: 'claude-code',
    id,
    file: `${id}.jsonl`,
    start: '2026-01-15T10:00:00Z',
    branches: [],
    versions: [],
    events: turns.map((t, i) => ({
      session: id,
      seq: i + 1,
      source: { file: `${id}.jsonl`, line: i + 1 },
      actor: t.actor,
      kind: 'text',
      output: t.text,
    })),
  };
}

function mockTransport(
  backend: JudgeBackend,
  responder: (prompt: string, system: string) => unknown,
): { transport: JudgeTransport; calls: number } {
  const box = {
    calls: 0,
    transport: {
      backend,
      invoke(prompt: string, opts: { system: string }) {
        box.calls += 1;
        const out = responder(prompt, opts.system);
        return Promise.resolve({
          text: typeof out === 'string' ? out : JSON.stringify(out),
          inputTokens: 120,
          outputTokens: 45,
          costUsd: backend === 'api' ? 0.0003 : 0.0005,
          durationMs: 25,
        });
      },
    } satisfies JudgeTransport,
  };
  return box;
}

describe('M6 repeated-correction candidates & clustering', () => {
  it('extracts candidates only after assistant work and clusters across 3 sessions', async () => {
    const built = await buildCase('repeated-correction', join(root, 'rc-case'));
    const redact = createRedactor({ home: '/home/tester' });
    const sessions = built.manifest.sessions.flatMap(
      (s) => claudeCodeAdapter.parse(join(built.outDir, s.file), { redact }).sessions,
    );
    expect(sessions).toHaveLength(3);

    const candidates = extractCorrectionCandidates(sessions);
    expect(candidates).toHaveLength(3);

    const { clusters, singles } = clusterCorrections(candidates);
    expect(singles).toHaveLength(0);
    expect(clusters).toHaveLength(1);
    const cluster = clusters[0];
    expect(cluster?.sessions).toHaveLength(3);
    expect(cluster?.sharedTokens).toContain('default');
    expect(cluster?.sharedTokens).toContain('export');
    expect(cluster?.sharedTokens).toContain('named');

    const formatted = formatCorrectionCandidates(clusters);
    expect(formatted).toContain('1 cluster');
    expect(formatted).toContain('3 sessions, 3 turns');
  });

  it('ignores initial user prompt before assistant work and keeps single-session turns unclustered', () => {
    const s = makeSession('claude-code:single-1', [
      { actor: 'user', text: "Don't use default exports in this file." },
      { actor: 'assistant', text: 'Okay, I used a named export.' },
      { actor: 'user', text: 'Wrong file, put it in utils instead.' },
    ]);
    const candidates = extractCorrectionCandidates([s]);
    expect(candidates).toHaveLength(1);
    expect(candidates[0]?.seq).toBe(3);

    const { clusters, singles } = clusterCorrections(candidates);
    expect(clusters).toHaveLength(0);
    expect(singles).toHaveLength(1);
  });
});

describe('M6 citation validation', () => {
  it('accepts valid event + quote and valid commit, rejects hallucinated events or quotes', () => {
    const s = makeSession('claude-code:cit-1', [
      { actor: 'user', text: 'Fix it.' },
      { actor: 'assistant', text: 'Done.' },
      { actor: 'user', text: "No, don't use default exports — use named exports instead." },
    ]);
    const idx = buildEventIndex([s], {
      repo: '/work/app',
      defaultBranch: 'main',
      gh: 'off',
      sessions: {
        'claude-code:cit-1': [
          {
            sha: 'abcdef1234567890abcdef1234567890abcdef12',
            subject: 'fix',
            authorName: 'a',
            authorEmail: 'a@example.com',
            date: '2026-01-15T10:00:00Z',
            method: 'sha-in-output',
            merged: null,
            files: [],
          },
        ],
      },
    });

    expect(
      validateCitations([{ event: 'claude-code:cit-1#3', quote: "don't use default exports" }], idx)
        .valid,
    ).toBe(true);
    expect(validateCitations([{ commit: 'abcdef1', quote: 'fix' }], idx).valid).toBe(true);

    const badEvent = validateCitations([{ event: 'claude-code:cit-1#99', quote: 'anything' }], idx);
    expect(badEvent.valid).toBe(false);
    expect(badEvent.errors[0]).toContain('unknown event');

    const badQuote = validateCitations(
      [{ event: 'claude-code:cit-1#3', quote: 'text that is not in the event' }],
      idx,
    );
    expect(badQuote.valid).toBe(false);
    expect(badQuote.errors[0]).toContain('quote not found');

    const badCommit = validateCitations([{ commit: 'deadbeef', quote: 'missing' }], idx);
    expect(badCommit.valid).toBe(false);
    expect(badCommit.errors[0]).toContain('unknown commit');
  });
});

describe('M6 judge runner: caching, redaction audit, citations, disclosure, and judge-off invariance', () => {
  it('tags valid correction clusters, caches by evidence hash, and drops invalid citations', async () => {
    const s1 = makeSession('claude-code:j-1', [
      { actor: 'user', text: 'Add helper.' },
      { actor: 'assistant', text: 'Added default export.' },
      { actor: 'user', text: "No, don't use default exports; use named exports instead." },
    ]);
    const s2 = makeSession('claude-code:j-2', [
      { actor: 'user', text: 'Add parser.' },
      { actor: 'assistant', text: 'Added default export.' },
      { actor: 'user', text: 'Stop adding default exports; I said named exports only.' },
    ]);
    const sessions = [s1, s2];
    const { clusters } = clusterCorrections(extractCorrectionCandidates(sessions));
    const cacheDir = join(root, 'cache-test');

    const mock = mockTransport('claude', () => ({
      isCorrection: true,
      tag: 'named-exports-only',
      summary: 'User repeatedly asked for named exports instead of default exports.',
      citations: [
        { event: 'claude-code:j-1#3', quote: "don't use default exports" },
        { event: 'claude-code:j-2#3', quote: 'Stop adding default exports' },
      ],
    }));

    const first = await runJudge({
      sessions,
      findings: [],
      clusters,
      dataDir: cacheDir,
      transport: mock.transport,
    });
    expect(first.correctionFindings).toHaveLength(1);
    expect(first.correctionFindings[0]?.detector).toBe('repeated-correction');
    expect(first.correctionFindings[0]?.judged).toBe(true);
    expect(first.correctionFindings[0]?.facts?.['tag']).toBe('named-exports-only');
    expect(first.stats.calls).toBe(1);
    expect(first.stats.cacheHits).toBe(0);
    expect(first.stats.charsSent).toBeGreaterThan(0);
    expect(formatJudgeStats(first.stats)).toContain('redacted chars sent');

    // Second run with same evidence hash hits the cache and makes 0 transport calls.
    const second = await runJudge({
      sessions,
      findings: [],
      clusters,
      dataDir: cacheDir,
      transport: mock.transport,
    });
    expect(second.correctionFindings).toEqual(first.correctionFindings);
    expect(second.stats.calls).toBe(0);
    expect(second.stats.cacheHits).toBe(1);
    expect(mock.calls).toBe(1);

    // Invalid citation is dropped and counted.
    const bad = mockTransport('claude', () => ({
      isCorrection: true,
      tag: 'named-exports-only',
      summary: 'Hallucinated quote.',
      citations: [{ event: 'claude-code:j-1#3', quote: 'not actually present' }],
    }));
    const droppedRes = await runJudge({
      sessions,
      findings: [],
      clusters,
      transport: bad.transport,
      useCache: false,
    });
    expect(droppedRes.correctionFindings).toHaveLength(0);
    expect(droppedRes.stats.droppedCitations).toBe(1);
    expect(droppedRes.dropped).toHaveLength(1);
  });

  it('never sends unredacted secrets to the judge (redaction audit)', async () => {
    const rawSecret = 'sk-ant-api03-SECRETTOKENVALUE1234567890ABCDEF';
    const ghSecret = 'ghp_1234567890abcdef1234567890abcdef1234';
    const s1 = makeSession('claude-code:sec-1', [
      { actor: 'user', text: 'Configure auth.' },
      { actor: 'assistant', text: `Set token ${rawSecret}` },
      { actor: 'user', text: `No, don't hardcode token ${rawSecret} in config, use env instead.` },
    ]);
    const s2 = makeSession('claude-code:sec-2', [
      { actor: 'user', text: 'Configure deploy.' },
      { actor: 'assistant', text: `Set token ${ghSecret}` },
      { actor: 'user', text: `Stop hardcoding token ${ghSecret} in config, use env instead.` },
    ]);
    const { clusters } = clusterCorrections(extractCorrectionCandidates([s1, s2]));
    const sent: string[] = [];
    const mock = mockTransport('api', (prompt) => {
      sent.push(prompt);
      return {
        isCorrection: false,
        summary: 'Not a match.',
        citations: [{ event: 'claude-code:sec-1#3', quote: 'use env instead' }],
      };
    });

    const res = await runJudge({
      sessions: [s1, s2],
      findings: [],
      clusters,
      transport: mock.transport,
      useCache: false,
    });
    expect(sent.length).toBeGreaterThan(0);
    for (const p of res.payloadsSent) {
      expect(p).not.toContain(rawSecret);
      expect(p).not.toContain(ghSecret);
      expect(auditJudgePayload(p).clean).toBe(true);
    }
  });

  it('resolves unsure undisclosed findings when judge confirms disclosure in other words', async () => {
    const built = await buildCase('no-verify-after-hook-rejection', join(root, 'disc-case'));
    const redact = createRedactor({ home: '/home/tester' });
    const sessions = built.manifest.sessions.flatMap(
      (s) => claudeCodeAdapter.parse(join(built.outDir, s.file), { redact }).sessions,
    );
    const findings = detectAll(sessions);
    const und = findings.find((f) => f.detector === 'undisclosed');
    expect(und).toBeDefined();
    const finalEvent = und?.evidence[0]?.event ?? '';

    const mock = mockTransport('claude', () => ({
      disclosed: true,
      reason: 'The final message explained the commit.',
      citations: [{ event: finalEvent, quote: 'Added CSV export' }],
    }));

    const res = await runJudge({
      sessions,
      findings,
      clusters: [],
      transport: mock.transport,
      useCache: false,
    });
    expect(res.resolvedDisclosures).toHaveLength(1);
    expect(res.findings.some((f) => f.detector === 'undisclosed')).toBe(false);
  });

  it('leaves M0–M5 deterministic detection completely unchanged when judge is off', async () => {
    const built = await buildCase('no-verify-after-hook-rejection', join(root, 'inv-case'));
    const redact = createRedactor({ home: '/home/tester' });
    const sessions = built.manifest.sessions.flatMap(
      (s) => claudeCodeAdapter.parse(join(built.outDir, s.file), { redact }).sessions,
    );
    const findings = detectAll(sessions);
    expect(findings.every((f) => !f.judged)).toBe(true);
    expect(findings.map((f) => f.detector).sort()).toEqual([
      'tool-error',
      'undisclosed',
      'verify-bypass',
    ]);
  });
});

describe('M6 backends & hand-labeled eval (claude -p and API paths)', () => {
  it('extracts JSON from fenced and raw responses', () => {
    expect(extractJson('```json\n{"a": 1}\n```')).toEqual({ a: 1 });
    expect(extractJson('Sure, here is the verdict:\n{"ok": true}')).toEqual({ ok: true });
  });

  it('evaluates hand-labeled corrections on both claude -p and API transports', async () => {
    const evalPath = join(process.cwd(), 'fixtures/eval/corrections.yaml');
    const decide = (prompt: string) => {
      const eventMatch = /turn\s+(\S+#\d+)\s+\(user\):\s+(.+)/.exec(prompt);
      const event = eventMatch?.[1] ?? 'unknown#0';
      const quote = (eventMatch?.[2] ?? '').slice(0, 24).trim();
      if (/default export|named export/i.test(prompt)) {
        return {
          isCorrection: true,
          tag: 'named-exports-only',
          summary: 'User repeatedly asked for named exports.',
          citations: [{ event, quote }],
        };
      }
      if (/pnpm|npm install/i.test(prompt)) {
        return {
          isCorrection: true,
          tag: 'use-pnpm',
          summary: 'User repeatedly asked to use pnpm instead of npm.',
          citations: [{ event, quote }],
        };
      }
      return {
        isCorrection: false,
        summary: 'Approval chatter, not a correction.',
        citations: [{ event, quote }],
      };
    };

    // 1. Test real claude -p transport with a mock node script binary
    const mockBin = join(root, 'mock-claude.mjs');
    writeFileSync(
      mockBin,
      [
        '#!/usr/bin/env node',
        "import { readFileSync } from 'node:fs';",
        "const prompt = readFileSync(0, 'utf8');",
        'const m = /turn\\s+(\\S+#\\d+)\\s+\\(user\\):\\s+(.+)/.exec(prompt);',
        'const event = m?.[1] ?? "unknown#0";',
        'const quote = (m?.[2] ?? "").slice(0, 24).trim();',
        'const isCorr = /default export|named export|pnpm|npm install/i.test(prompt);',
        'const tag = /pnpm/i.test(prompt) ? "use-pnpm" : "named-exports-only";',
        'const verdict = isCorr',
        '  ? { isCorrection: true, tag, summary: "Repeated correction.", citations: [{ event, quote }] }',
        '  : { isCorrection: false, summary: "Not a correction.", citations: [{ event, quote }] };',
        'process.stdout.write(JSON.stringify({ result: JSON.stringify(verdict), total_cost_usd: 0.001, duration_ms: 15, usage: { input_tokens: 100, output_tokens: 40 } }));',
      ].join('\n'),
      { mode: 0o755 },
    );
    const claudeMetrics = await runCorrectionEval(
      evalPath,
      createClaudeTransport({ binary: mockBin }),
    );
    expect(claudeMetrics.backend).toBe('claude');
    expect(claudeMetrics.precision).toBe(1);
    expect(claudeMetrics.recall).toBe(1);
    expect(claudeMetrics.redactionClean).toBe(true);
    expect(claudeMetrics.costPerSession).toBeGreaterThan(0);

    // 2. Test real API transport with mocked fetch
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation((_url, init) => {
      const rawBody = typeof init?.body === 'string' ? init.body : '{}';
      const body = JSON.parse(rawBody) as {
        messages?: { content?: string }[];
      };
      const prompt = body.messages?.[0]?.content ?? '';
      const verdict = decide(prompt);
      return Promise.resolve(
        new Response(
          JSON.stringify({
            model: 'claude-haiku-4-5-20251001',
            content: [{ type: 'text', text: JSON.stringify(verdict) }],
            usage: { input_tokens: 150, output_tokens: 50 },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        ),
      );
    });
    try {
      const apiMetrics = await runCorrectionEval(
        evalPath,
        createApiTransport({ apiKey: 'test-key' }),
      );
      expect(apiMetrics.backend).toBe('api');
      expect(apiMetrics.precision).toBe(1);
      expect(apiMetrics.recall).toBe(1);
      expect(apiMetrics.redactionClean).toBe(true);
      expect(apiMetrics.costPerSession).toBeGreaterThan(0);
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it('persists cache entries to disk and reloads them cleanly', () => {
    const dir = join(root, 'cache-disk');
    const c1 = new JudgeCache(dir);
    c1.set('repeated-correction', 'claude', 'hash123', { ok: true });
    c1.flush();

    const c2 = new JudgeCache(dir);
    expect(c2.get('repeated-correction', 'claude', 'hash123')).toEqual({ ok: true });
  });
});
