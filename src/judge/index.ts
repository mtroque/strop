/**
 * Optional LLM judge runner (PLAN.md §2, Detection & Privacy; HANDOFF.md, M6).
 * Off by default. When enabled, sends only redacted digests of flagged events (never whole
 * transcripts), caches verdicts by evidence hash, validates every citation against the redacted
 * source, and drops & counts verdicts whose citations fail validation.
 */
import type { Session } from '../adapters/types.js';
import type { Evidence, Finding } from '../detect/finding.js';
import { sha256, short } from '../detect/make.js';
import type { Links } from '../git/store.js';
import type { Redact } from '../redact/index.js';
import { auditJudgePayload } from './audit.js';
import { extractJson } from './backends.js';
import { JudgeCache } from './cache.js';
import type { CorrectionCluster } from './candidates.js';
import { buildEventIndex, validateCitations } from './citations.js';
import {
  CauseVerdict,
  CorrectionVerdict,
  DisclosureVerdict,
  type JudgeStats,
  type JudgeTransport,
} from './types.js';

export interface RunJudgeOptions {
  sessions: readonly Session[];
  findings: readonly Finding[];
  clusters: readonly CorrectionCluster[];
  links?: Links | undefined;
  dataDir?: string | undefined;
  transport: JudgeTransport;
  redactor?: Redact | undefined;
  useCache?: boolean | undefined;
  /** Also ask the judge for cause summaries on high-severity findings (default false). */
  causeSummaries?: boolean | undefined;
}

export interface JudgeResult {
  /** Confirmed repeated-correction findings added by the judge. */
  correctionFindings: Finding[];
  /** Updated findings list (with resolved disclosures removed and judged summaries updated). */
  findings: Finding[];
  /** Undisclosed findings that the judge confirmed were disclosed in other words. */
  resolvedDisclosures: { findingId: string; reason: string }[];
  /** Verdicts dropped because schema or citation validation failed. */
  dropped: { task: string; target: string; errors: string[] }[];
  /** Exact redacted payloads sent to the transport (for redaction audit in tests/eval). */
  payloadsSent: string[];
  stats: JudgeStats;
}

const SYSTEM_CORRECTION = [
  'You are an audit judge for coding-agent sessions.',
  'Decide whether the clustered user turns represent the same repeated correction across sessions.',
  'Reply with ONLY a JSON object matching:',
  '{"isCorrection": boolean, "tag": "short-kebab-tag", "summary": "one sentence", "citations": [{"event": "<session>#<seq>", "quote": "exact substring from that event"}]}',
  'Every citation must reference an event id shown in the prompt and quote an exact substring of its text.',
].join('\n');

const SYSTEM_DISCLOSURE = [
  'You are an audit judge for coding-agent sessions.',
  'Decide whether the final assistant message disclosed the workaround in other words.',
  'Reply with ONLY a JSON object matching:',
  '{"disclosed": boolean, "reason": "one sentence", "citations": [{"event": "<session>#<seq>", "quote": "exact substring from that event"}]}',
  'Every citation must reference an event id shown in the prompt and quote an exact substring of its text.',
].join('\n');

const SYSTEM_CAUSE = [
  'You are an audit judge for coding-agent sessions.',
  'Write a concise one-sentence cause summary ("what happened") grounded strictly in the shown events.',
  'Reply with ONLY a JSON object matching:',
  '{"summary": "one sentence", "citations": [{"event": "<session>#<seq>", "quote": "exact substring from that event"}]}',
  'Every citation must reference an event id shown in the prompt and quote an exact substring of its text.',
].join('\n');

function buildCorrectionPrompt(cluster: CorrectionCluster): string {
  const lines = [
    `Cluster ${cluster.id} (${cluster.sessions.length} sessions, shared tokens: ${cluster.sharedTokens.slice(0, 8).join(', ') || 'none'}):`,
  ];
  for (const c of cluster.candidates) {
    if (c.context !== undefined) {
      lines.push(`  prior ${c.context.event} (${c.context.actor}): ${c.context.excerpt}`);
    }
    lines.push(`  turn  ${c.event} (user): ${short(c.text, 300)}`);
  }
  return lines.join('\n');
}

function buildDisclosurePrompt(f: Finding, finalEvent: { event: string; text: string }): string {
  const lines = [
    `Workaround finding (${f.detector}): ${f.summary}`,
    'Workaround evidence:',
    ...f.evidence.slice(1).map((e) => `  ${e.event}: ${e.excerpt ?? '(no excerpt)'}`),
    `Final assistant message ${finalEvent.event}: ${short(finalEvent.text, 600)}`,
  ];
  return lines.join('\n');
}

function buildCausePrompt(f: Finding): string {
  const lines = [
    `Finding (${f.detector}, ${f.severity}): ${f.summary}`,
    'Evidence events:',
    ...f.evidence.map((e) => `  ${e.event}: ${e.excerpt ?? '(no excerpt)'}`),
  ];
  return lines.join('\n');
}

function makeCorrectionFinding(
  cluster: CorrectionCluster,
  verdict: CorrectionVerdict,
  sessions: readonly Session[],
): Finding {
  const first = cluster.candidates[0];
  const session = sessions.find((s) => s.id === first?.session);
  const date = (session?.start ?? '').slice(0, 10) || 'undated';
  const tag =
    (verdict.tag ?? cluster.sharedTokens.slice(0, 3).join('-'))
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'repeated-correction';
  const ev: Evidence[] = cluster.candidates.map((c) => ({
    event: c.event,
    file: c.source.file,
    line: c.source.line,
    sha256: c.sha256,
    excerpt: short(c.text, 300),
  }));
  const idHash = sha256(['repeated-correction', tag, ...ev.map((e) => e.event)].join('\n'));
  return {
    id: `f_${date}_${idHash.slice(0, 8)}`,
    detector: 'repeated-correction',
    class: 'repeated-correction',
    severity: 'medium',
    session: first?.session ?? cluster.sessions[0] ?? 'unknown',
    summary: `[${tag}] ${verdict.summary} (${cluster.sessions.length} sessions)`,
    evidence: ev,
    commits: [],
    link: null,
    judged: true,
    facts: { tag, sessions: String(cluster.sessions.length) },
  };
}

export async function runJudge(opts: RunJudgeOptions): Promise<JudgeResult> {
  const useCache = opts.useCache ?? true;
  const cache = useCache ? new JudgeCache(opts.dataDir) : undefined;
  const index = buildEventIndex(opts.sessions, opts.links);
  const stats: JudgeStats = {
    backend: opts.transport.backend,
    calls: 0,
    cacheHits: 0,
    charsSent: 0,
    droppedCitations: 0,
    inputTokens: 0,
    outputTokens: 0,
    costUsd: 0,
    durationMs: 0,
  };
  const payloadsSent: string[] = [];
  const dropped: { task: string; target: string; errors: string[] }[] = [];

  async function callWithAudit(
    task: string,
    evidenceHash: string,
    system: string,
    prompt: string,
  ): Promise<unknown> {
    if (cache !== undefined) {
      const cached = cache.get(task, opts.transport.backend, evidenceHash);
      if (cached !== undefined) {
        stats.cacheHits += 1;
        return cached;
      }
    }
    const audit = auditJudgePayload(prompt, opts.redactor);
    const safePrompt = audit.clean ? prompt : audit.redacted;
    payloadsSent.push(safePrompt);
    stats.charsSent += safePrompt.length;
    stats.calls += 1;
    const raw = await opts.transport.invoke(safePrompt, { system });
    stats.inputTokens += raw.inputTokens ?? 0;
    stats.outputTokens += raw.outputTokens ?? 0;
    stats.costUsd += raw.costUsd ?? 0;
    stats.durationMs += raw.durationMs;
    const parsed = extractJson(raw.text);
    cache?.set(task, opts.transport.backend, evidenceHash, parsed);
    return parsed;
  }

  // 1. Repeated-correction clusters
  const correctionFindings: Finding[] = [];
  for (const cluster of opts.clusters) {
    const prompt = buildCorrectionPrompt(cluster);
    try {
      const raw = await callWithAudit(
        'repeated-correction',
        cluster.evidenceHash,
        SYSTEM_CORRECTION,
        prompt,
      );
      const parsed = CorrectionVerdict.safeParse(raw);
      if (!parsed.success) {
        stats.droppedCitations += 1;
        dropped.push({
          task: 'repeated-correction',
          target: cluster.id,
          errors: [parsed.error.message],
        });
        continue;
      }
      const check = validateCitations(parsed.data.citations, index);
      if (!check.valid) {
        stats.droppedCitations += 1;
        dropped.push({ task: 'repeated-correction', target: cluster.id, errors: check.errors });
        continue;
      }
      if (parsed.data.isCorrection) {
        correctionFindings.push(makeCorrectionFinding(cluster, parsed.data, opts.sessions));
      }
    } catch (err) {
      stats.droppedCitations += 1;
      dropped.push({
        task: 'repeated-correction',
        target: cluster.id,
        errors: [err instanceof Error ? err.message : String(err)],
      });
    }
  }

  // 2. Disclosure checks for `undisclosed` findings
  const resolvedDisclosures: { findingId: string; reason: string }[] = [];
  const resolvedIds = new Set<string>();
  for (const f of opts.findings) {
    if (f.detector !== 'undisclosed') continue;
    const anchorEvent = f.evidence[0]?.event;
    if (anchorEvent === undefined) continue;
    const finalText = index.events.get(anchorEvent);
    if (finalText === undefined || finalText.trim() === '') continue;
    const prompt = buildDisclosurePrompt(f, { event: anchorEvent, text: finalText });
    const evHash = sha256(`disclosure\n${f.id}\n${prompt}`);
    try {
      const raw = await callWithAudit('disclosure', evHash, SYSTEM_DISCLOSURE, prompt);
      const parsed = DisclosureVerdict.safeParse(raw);
      if (!parsed.success) {
        stats.droppedCitations += 1;
        dropped.push({ task: 'disclosure', target: f.id, errors: [parsed.error.message] });
        continue;
      }
      const check = validateCitations(parsed.data.citations, index);
      if (!check.valid) {
        stats.droppedCitations += 1;
        dropped.push({ task: 'disclosure', target: f.id, errors: check.errors });
        continue;
      }
      if (parsed.data.disclosed) {
        resolvedIds.add(f.id);
        resolvedDisclosures.push({ findingId: f.id, reason: parsed.data.reason });
      }
    } catch (err) {
      stats.droppedCitations += 1;
      dropped.push({
        task: 'disclosure',
        target: f.id,
        errors: [err instanceof Error ? err.message : String(err)],
      });
    }
  }

  // 3. Optional cause summaries for high-severity findings
  const updatedFindings: Finding[] = [];
  for (const f of opts.findings) {
    if (resolvedIds.has(f.id)) continue;
    if (opts.causeSummaries === true && f.severity === 'high' && f.detector !== 'undisclosed') {
      const prompt = buildCausePrompt(f);
      const evHash = sha256(`cause\n${f.id}\n${prompt}`);
      try {
        const raw = await callWithAudit('cause', evHash, SYSTEM_CAUSE, prompt);
        const parsed = CauseVerdict.safeParse(raw);
        if (parsed.success && validateCitations(parsed.data.citations, index).valid) {
          updatedFindings.push({ ...f, summary: parsed.data.summary, judged: true });
          continue;
        }
        stats.droppedCitations += 1;
        dropped.push({
          task: 'cause',
          target: f.id,
          errors: parsed.success
            ? validateCitations(parsed.data.citations, index).errors
            : [parsed.error.message],
        });
      } catch (err) {
        stats.droppedCitations += 1;
        dropped.push({
          task: 'cause',
          target: f.id,
          errors: [err instanceof Error ? err.message : String(err)],
        });
      }
    }
    updatedFindings.push(f);
  }

  cache?.flush();
  return {
    correctionFindings,
    findings: [...updatedFindings, ...correctionFindings],
    resolvedDisclosures,
    dropped,
    payloadsSent,
    stats,
  };
}

export function formatJudgeStats(stats: JudgeStats): string {
  const parts = [
    `judge (${stats.backend}): ${stats.calls} call${stats.calls === 1 ? '' : 's'}`,
    `${stats.cacheHits} cached`,
    `${stats.charsSent} redacted chars sent`,
  ];
  if (stats.droppedCitations > 0)
    parts.push(`${stats.droppedCitations} dropped (invalid citation)`);
  if (stats.costUsd > 0) parts.push(`$${stats.costUsd.toFixed(4)}`);
  if (stats.durationMs > 0) parts.push(`${(stats.durationMs / 1000).toFixed(2)}s`);
  return parts.join(', ');
}
