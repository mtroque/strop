/**
 * Hand-labeled findings (PLAN.md §2, Measurement): a finding labeled a false positive is not a
 * recurrence. The files are pointers only (detector, event, verdict), the format of
 * fixtures/eval/dogfood.yaml, and are listed under `measure.labels` in strop.config.yaml.
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { z } from 'zod';
import type { Finding } from '../detect/finding.js';

const LabelFile = z.object({
  labels: z
    .array(
      z.object({
        detector: z.string(),
        event: z.string(),
        verdict: z.enum(['tp', 'fp']),
      }),
    )
    .default([]),
  /**
   * Calls made on purpose to test a check (a command run to see the hook block it). They are not
   * the check firing, and not exposure.
   */
  tests: z.array(z.object({ event: z.string(), note: z.string() })).default([]),
});

export interface Labels {
  /** "<detector> <event>" of each finding labeled a false positive. */
  falsePositives: ReadonlySet<string>;
  /** "<session>#<seq>" of each call labeled a test of a check. */
  tests: ReadonlySet<string>;
}

export const NO_LABELS: Labels = { falsePositives: new Set(), tests: new Set() };

export function readLabels(project: string, files: readonly string[]): Labels {
  const out = new Set<string>();
  const tests = new Set<string>();
  for (const f of files) {
    const path = join(project, f);
    if (!existsSync(path)) throw new Error(`measure.labels: ${f} does not exist`);
    const parsed = LabelFile.safeParse(parseYaml(readFileSync(path, 'utf8')));
    if (!parsed.success) throw new Error(`${f}: ${z.prettifyError(parsed.error)}`);
    for (const l of parsed.data.labels) if (l.verdict === 'fp') out.add(`${l.detector} ${l.event}`);
    for (const t of parsed.data.tests) tests.add(t.event);
  }
  return { falsePositives: out, tests };
}

export function isFalsePositive(labels: Labels, f: Finding): boolean {
  return f.evidence.some((e) => labels.falsePositives.has(`${f.detector} ${e.event}`));
}
