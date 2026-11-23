import { z } from 'zod';

/** One evidence pointer (PLAN.md §4). Excerpts are redacted and at most 300 characters. */
export const Evidence = z.object({
  /** "<session>#<seq>" */
  event: z.string().min(1),
  file: z.string().optional(),
  line: z.number().int().positive().optional(),
  sha256: z.string().optional(),
  excerpt: z.string().max(300).optional(),
});
export type Evidence = z.infer<typeof Evidence>;

export const Severity = z.enum(['high', 'medium', 'low']);
export type Severity = z.infer<typeof Severity>;

/** A finding, one per line in .strop/findings/<date>.jsonl (PLAN.md §4). */
export const Finding = z.object({
  id: z.string().min(1),
  detector: z.string().min(1),
  class: z.string().min(1),
  severity: Severity,
  session: z.string().min(1),
  summary: z.string().min(1),
  evidence: z.array(Evidence).min(1),
  commits: z.array(z.string()),
  link: z.string().nullable(),
  judged: z.boolean(),
  /**
   * What the finding is about, as short key/values (the kind of bypass, the tool, the category).
   * Findings cluster on detector plus these, and fix templates read them (PLAN.md §4).
   */
  facts: z.record(z.string(), z.string()).optional(),
});
export type Finding = z.infer<typeof Finding>;
