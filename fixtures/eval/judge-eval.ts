/**
 * Evaluation runner for the hand-labeled repeated-correction set (HANDOFF.md, M6 guardrails).
 * Reports precision, recall, redaction audit, cost and time per session for a given JudgeTransport.
 */
import { readFileSync } from 'node:fs';
import { parse as parseYaml } from 'yaml';
import { z } from 'zod';
import type { Session } from '../../src/adapters/types.js';
import { auditJudgePayload } from '../../src/judge/audit.js';
import { clusterCorrections, extractCorrectionCandidates } from '../../src/judge/candidates.js';
import { runJudge } from '../../src/judge/index.js';
import type { JudgeBackend, JudgeTransport } from '../../src/judge/types.js';

const EvalCase = z.object({
  name: z.string().min(1),
  expectedTag: z.string().nullable(),
  isCorrection: z.boolean(),
  sessions: z
    .array(
      z.object({
        id: z.string().min(1),
        prior: z.string().min(1),
        user: z.string().min(1),
      }),
    )
    .min(1),
});

const EvalDataset = z.object({
  cases: z.array(EvalCase).min(1),
});

export interface JudgeEvalMetrics {
  backend: JudgeBackend;
  cases: number;
  sessions: number;
  tp: number;
  fp: number;
  fn: number;
  precision: number | null;
  recall: number | null;
  redactionClean: boolean;
  charsSent: number;
  costUsd: number;
  costPerSession: number;
  durationMs: number;
  durationPerSessionMs: number;
}

export async function runCorrectionEval(
  yamlPath: string,
  transport: JudgeTransport,
): Promise<JudgeEvalMetrics> {
  const raw: unknown = parseYaml(readFileSync(yamlPath, 'utf8'));
  const data = EvalDataset.parse(raw);

  let tp = 0;
  let fp = 0;
  let fn = 0;
  let totalSessions = 0;
  let redactionClean = true;
  let charsSent = 0;
  let costUsd = 0;
  let durationMs = 0;

  for (const c of data.cases) {
    const sessions: Session[] = c.sessions.map((s) => ({
      adapter: 'claude-code',
      id: s.id,
      file: `${s.id}.jsonl`,
      start: '2026-01-15T10:00:00Z',
      branches: [],
      versions: [],
      events: [
        {
          session: s.id,
          seq: 1,
          source: { file: `${s.id}.jsonl`, line: 1 },
          actor: 'user',
          kind: 'text',
          output: 'Do the task.',
        },
        {
          session: s.id,
          seq: 2,
          source: { file: `${s.id}.jsonl`, line: 2 },
          actor: 'assistant',
          kind: 'text',
          output: s.prior,
        },
        {
          session: s.id,
          seq: 3,
          source: { file: `${s.id}.jsonl`, line: 3 },
          actor: 'user',
          kind: 'text',
          output: s.user,
        },
      ],
    }));
    totalSessions += sessions.length;

    const candidates = extractCorrectionCandidates(sessions);
    const { clusters } = clusterCorrections(candidates);
    const judged = await runJudge({
      sessions,
      findings: [],
      clusters,
      transport,
      useCache: false,
    });

    for (const payload of judged.payloadsSent) {
      if (!auditJudgePayload(payload).clean) redactionClean = false;
    }
    charsSent += judged.stats.charsSent;
    costUsd += judged.stats.costUsd;
    durationMs += judged.stats.durationMs;

    const predicted = judged.correctionFindings.length > 0;
    if (c.isCorrection && predicted) tp += 1;
    else if (!c.isCorrection && predicted) fp += 1;
    else if (c.isCorrection && !predicted) fn += 1;
  }

  return {
    backend: transport.backend,
    cases: data.cases.length,
    sessions: totalSessions,
    tp,
    fp,
    fn,
    precision: tp + fp === 0 ? null : tp / (tp + fp),
    recall: tp + fn === 0 ? null : tp / (tp + fn),
    redactionClean,
    charsSent,
    costUsd,
    costPerSession: totalSessions > 0 ? costUsd / totalSessions : 0,
    durationMs,
    durationPerSessionMs: totalSessions > 0 ? durationMs / totalSessions : 0,
  };
}
