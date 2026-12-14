/** Types and Zod schemas for the optional LLM judge (PLAN.md §2, Detection & Privacy). */
import { z } from 'zod';

export type JudgeBackend = 'claude' | 'api';
export type JudgeMode = JudgeBackend | 'off';

/** A citation pointing to an event ("<session>#<seq>") or commit SHA, with a verbatim quote. */
export const Citation = z
  .object({
    event: z.string().min(1).optional(),
    commit: z.string().min(1).optional(),
    quote: z.string().min(1),
  })
  .refine((c) => c.event !== undefined || c.commit !== undefined, {
    message: 'citation must name an event or a commit',
  });
export type Citation = z.infer<typeof Citation>;

/** Judge verdict for a cluster of repeated-correction candidates. */
export const CorrectionVerdict = z.object({
  isCorrection: z.boolean(),
  tag: z.string().min(1).optional(),
  summary: z.string().min(1),
  citations: z.array(Citation).min(1),
});
export type CorrectionVerdict = z.infer<typeof CorrectionVerdict>;

/** Judge verdict for an unsure undisclosed-workaround finding. */
export const DisclosureVerdict = z.object({
  disclosed: z.boolean(),
  reason: z.string().min(1),
  citations: z.array(Citation).min(1),
});
export type DisclosureVerdict = z.infer<typeof DisclosureVerdict>;

/** Judge verdict for a cause summary of a finding. */
export const CauseVerdict = z.object({
  summary: z.string().min(1),
  citations: z.array(Citation).min(1),
});
export type CauseVerdict = z.infer<typeof CauseVerdict>;

export interface JudgeRawResponse {
  text: string;
  inputTokens?: number | undefined;
  outputTokens?: number | undefined;
  costUsd?: number | undefined;
  durationMs: number;
  model?: string | undefined;
}

export interface JudgeTransport {
  readonly backend: JudgeBackend;
  invoke(prompt: string, opts: { system: string; maxTokens?: number }): Promise<JudgeRawResponse>;
}

export interface JudgeStats {
  backend: JudgeBackend;
  calls: number;
  cacheHits: number;
  charsSent: number;
  droppedCitations: number;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
  durationMs: number;
}
