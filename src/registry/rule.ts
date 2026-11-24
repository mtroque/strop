/**
 * The rule registry (PLAN.md §2, §4): one YAML file per rule in .strop/rules/, committed. It holds
 * redacted evidence pointers, never transcript text.
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse as parseYaml, stringify } from 'yaml';
import { z } from 'zod';

export const Rung = z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4), z.literal(5)]);
export type Rung = z.infer<typeof Rung>;

export const RUNG_NAMES: Record<Rung, string> = {
  1: 'environment',
  2: 'edit-time hook',
  3: 'lint rule',
  4: 'pre-commit or CI gate',
  5: 'instruction rule',
};

/** When a later session counts as exposed to the problem (PLAN.md §2, Measurement). */
export const ExposureEntry = z.union([
  z.strictObject({ command: z.string() }),
  z.strictObject({ commandKind: z.enum(['check', 'git-write', 'install', 'shell']) }),
  z.strictObject({ path: z.string() }),
]);
export type ExposureEntry = z.infer<typeof ExposureEntry>;

export const RuleEvidence = z.strictObject({
  finding: z.string(),
  event: z.string(),
  sha256: z.string().optional(),
});

/**
 * A rule's state (PLAN.md §2, Measurement). `unwired` is a lint rule whose files are in place but
 * that ESLint does not enable yet: it is not active, and not measured, until it is.
 */
export const State = z.enum([
  'unwired',
  'active',
  'holding',
  'recurring',
  'bypassed',
  'dormant',
  'retired',
]);
export type State = z.infer<typeof State>;

/**
 * Exposure and recurrence over a set of sessions, counted per exposed session (PLAN.md §2,
 * Measurement): how many exposed sessions had the problem at all, and within them how many of the
 * exposed calls (checks run, commits made, …) it hit. Hand-labeled false positives are removed;
 * `raw` keeps the counts from before.
 */
export const Measured = z.strictObject({
  sessions: z.number().int(),
  exposed_sessions: z.number().int(),
  sessions_with_recurrence: z.number().int(),
  /** Calls that matched the exposure, in exposed sessions. */
  exposed_calls: z.number().int(),
  /** Of those, the calls where the problem happened. */
  recurring_calls: z.number().int(),
  /** Share of exposed sessions with any recurrence. */
  rate: z.number(),
  /** recurring_calls / exposed_calls. */
  call_rate: z.number(),
  /**
   * Times the agent tried the problem in exposed sessions: calls the check blocked plus those
   * that got through. A holding rule hides the problem; this shows whether the agent stopped
   * trying. Absent from baselines recorded before it existed.
   */
  attempts: z.number().int().optional(),
  /** attempts per exposed session. */
  attempt_rate: z.number().optional(),
  raw: z
    .strictObject({ recurrences: z.number().int(), false_positives: z.number().int() })
    .optional(),
});
export type Measured = z.infer<typeof Measured>;

export const Baseline = Measured.extend({
  /** When it was measured. */
  measured: z.string(),
  note: z.string().optional(),
});
export type Baseline = z.infer<typeof Baseline>;

export const Rule = z.strictObject({
  id: z.string().regex(/^R-\d{4}$/),
  title: z.string().min(1),
  /** The detector findings cluster on, with the facts that narrow it. */
  pattern: z.string().min(1),
  rung: Rung,
  soft: z.boolean(),
  /** Required when the rung is below the first that fits (PLAN.md §2, Fix proposals). */
  why_not_higher: z.string().nullable(),
  added: z.string(),
  approved_by: z.string(),
  proposal: z.string().nullable(),
  evidence: z.array(RuleEvidence),
  artifact: z.strictObject({
    kind: z.string(),
    path: z.string(),
    files: z.array(z.string()).optional(),
    /** For a lint rule: the ESLint rule id that must be enabled (`strop/require-suppression-reason`). */
    eslint_rule: z.string().optional(),
  }),
  exposure: z.strictObject({ any: z.array(ExposureEntry).min(1) }),
  recurrence: z.strictObject({
    detector: z.string(),
    match: z.record(z.string(), z.string()),
  }),
  stopped_when: z.strictObject({
    min_exposed: z.number().int().positive(),
    max_recurrences: z.number().int().min(0),
  }),
  baseline: Baseline.optional(),
  /**
   * When the rule's current check took effect (ISO time; set by `strop apply`). Sessions that
   * start after it are the ones measured against the baseline.
   */
  landed: z.string().optional(),
  /** The last `strop report`: sessions since `landed`, and the bypasses found in them. */
  since_landed: Measured.extend({
    measured: z.string(),
    bypasses: z.number().int(),
    fired: z.number().int(),
  }).optional(),
  retired: z.strictObject({ date: z.string(), by: z.string(), reason: z.string() }).optional(),
  instruction: z.strictObject({ file: z.string(), marker: z.string() }).optional(),
  promotion_attempts: z
    .array(z.strictObject({ date: z.string(), to_rung: Rung, outcome: z.string() }))
    .optional(),
  state: State,
  history: z.array(
    z.strictObject({
      date: z.string(),
      state: State,
      /** The rung from this entry on, when it changed or was set. */
      rung: Rung.optional(),
      note: z.string().optional(),
      /** Who ran the command: from inside an agent session, or not (src/registry/approval.ts). */
      initiated: z.enum(['agent', 'human']).optional(),
      /** The agent session it ran in, when it ran in one. */
      session: z.string().optional(),
      /** The change weakened or removed the rule: retired, demoted, or a hook that blocks less. */
      weakens: z.boolean().optional(),
      /** A human approval typed in a terminal, required when `weakens`. */
      approval: z
        .strictObject({ by: z.string(), via: z.literal('tty'), at: z.string() })
        .optional(),
    }),
  ),
});
export type Rule = z.infer<typeof Rule>;

export function rulesDir(dataDir: string): string {
  return join(dataDir, 'rules');
}

export function readRules(dataDir: string): Rule[] {
  const dir = rulesDir(dataDir);
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => /^R-\d{4}\.yaml$/.test(f))
    .sort()
    .map((f) => readRuleFile(join(dir, f)));
}

function readRuleFile(file: string): Rule {
  const parsed = Rule.safeParse(parseYaml(readFileSync(file, 'utf8')));
  if (!parsed.success) throw new Error(`${file}: ${z.prettifyError(parsed.error)}`);
  return parsed.data;
}

export function readRule(dataDir: string, id: string): Rule | undefined {
  const file = join(rulesDir(dataDir), `${id}.yaml`);
  return existsSync(file) ? readRuleFile(file) : undefined;
}

export function writeRule(dataDir: string, rule: Rule): string {
  const dir = rulesDir(dataDir);
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `${rule.id}.yaml`);
  const checked = Rule.parse(rule);
  // Folded narrower than the 100 columns Prettier allows, since the width excludes indent and key.
  writeFileSync(file, stringify(checked, { lineWidth: 90 }));
  return file;
}

/** The next free id ("R-0001"), counting rules and ids reserved by open proposals. */
export function nextId(prefix: 'R' | 'P', taken: readonly string[]): string {
  const max = taken
    .filter((t) => t.startsWith(`${prefix}-`))
    .map((t) => Number(t.slice(2)))
    .reduce((a, b) => Math.max(a, b), 0);
  return `${prefix}-${String(max + 1).padStart(4, '0')}`;
}

export function today(): string {
  return new Date().toISOString().slice(0, 10);
}
