/**
 * Eval outputs (PLAN.md §5): docs/EVAL.md, the table in the README, and the baseline that CI
 * holds every detector to.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { z } from 'zod';
import type { EvalResult } from './run.js';
import { precision, recall } from './score.js';

export const README_START = '<!-- eval:start -->';
export const README_END = '<!-- eval:end -->';

const Score = z.object({ precision: z.number().nullable(), recall: z.number().nullable() });
export const Baseline = z.object({ detectors: z.record(z.string(), Score) });
export type Baseline = z.infer<typeof Baseline>;

const EPSILON = 1e-9;

export const Dogfood = z.object({
  snapshot: z.string(),
  sessions: z.number(),
  labels: z.array(
    z.object({
      detector: z.string(),
      severity: z.string(),
      event: z.string(),
      verdict: z.enum(['tp', 'fp']),
      note: z.string(),
    }),
  ),
});
export type Dogfood = z.infer<typeof Dogfood>;

export interface VerifiedExpectation {
  case: string;
  detector: string;
  how: string;
}

/** Dogfood false positives found and fixed before the current snapshot. */
const FIXED_BEFORE_SNAPSHOT = [
  '`harness-block`: harness phrases quoted in successful output (a grep of the harness binary), 2 findings. Fixed in M2: blocks match only error results that start with the message.',
  '`suppression-added` and `undisclosed`: `@ts-ignore` inside multi-line template literals (fixture text, a diff sample in a test), 3 findings. Fixed in M3 with a JS/TS lexer.',
  '`test-weakened` (in `strop check`): `it.skip(` quoted as data in test tables, 9 findings. Fixed in M3 with the same lexer.',
  '`done-claim`: a plan in the future tense ("…, each verified, then M4") read as a claim, 1 finding. Fixed in the M3 review: future-tense sentences are not claims.',
];

const KNOWN_LIMITS = [
  "`masked-failure` reads failure text anywhere in the output of a call that runs a check, commit or install. When the same call also prints data that contains failure-looking text (a digest or a findings table), that counts too: output can't be attributed to one command of a chain. Limiting the signal to check runners was tried in the M3 review; it lost the motivating cases (a rejected commit and a hidden install error dropped to low) and removed one false positive only through a classifier bug, so it was not kept. The `dogfood-regressions` case holds this as an expected false positive.",
];

function dogfoodSection(d: Dogfood): string[] {
  const by = new Map<string, { tp: number; fp: number }>();
  for (const l of d.labels) {
    const t = by.get(l.detector) ?? { tp: 0, fp: 0 };
    t[l.verdict] += 1;
    by.set(l.detector, t);
  }
  const rows = [...by].sort(([a], [b]) => a.localeCompare(b));
  const fp = d.labels.filter((l) => l.verdict === 'fp').length;
  return [
    '## Dogfood (hand-labeled)',
    '',
    `Every finding from running Strop on the Claude Code session${d.sessions === 1 ? '' : 's'} that built it, labeled by hand after reading each one's command and output (\`fixtures/eval/dogfood.yaml\`, pointers only). Snapshot ${d.snapshot}: ${d.labels.length} findings, ${fp} false positive${fp === 1 ? '' : 's'}. Only precision is measured; recall on real sessions would need every event labeled.`,
    '',
    '| Detector | Labeled | TP | FP | Precision |',
    '|---|--:|--:|--:|--:|',
    ...rows.map(
      ([det, t]) =>
        `| \`${det}\` | ${t.tp + t.fp} | ${t.tp} | ${t.fp} | ${fmt(t.tp / (t.tp + t.fp))} |`,
    ),
    '',
    'Detectors that found nothing in the session are not listed.',
    '',
    '**These numbers are biased.** The agent in these sessions is building the detectors and rules it is measured on, and knows what they flag. Launch numbers for precision and for rule measurement come from other repos (Tablekeeper first).',
    '',
    'Fixed before this snapshot:',
    '',
    ...FIXED_BEFORE_SNAPSHOT.map((f) => `- ${f}`),
    '',
    '## Known limits',
    '',
    ...KNOWN_LIMITS.map((k) => `- ${k}`),
    '',
  ];
}

function round(n: number | null): number | null {
  return n === null ? null : Math.round(n * 1000) / 1000;
}

function fmt(n: number | null): string {
  return n === null ? '-' : n.toFixed(2);
}

export function currentScores(r: EvalResult): Baseline {
  const detectors: Baseline['detectors'] = {};
  for (const d of [...r.detectors].sort()) {
    const t = r.tallies.get(d) ?? { expected: 0, found: 0, tp: 0, fp: 0, fn: 0 };
    detectors[d] = { precision: round(precision(t)), recall: round(recall(t)) };
  }
  return { detectors };
}

export function readBaseline(file: string): Baseline | undefined {
  if (!existsSync(file)) return undefined;
  return Baseline.parse(JSON.parse(readFileSync(file, 'utf8')));
}

export function writeBaseline(file: string, b: Baseline): void {
  writeFileSync(file, JSON.stringify(b, null, 2) + '\n');
}

export interface Gate {
  failures: string[];
  improvements: string[];
}

/**
 * Compares the current scores with the baseline. Every registered detector needs a baseline, and
 * neither its precision nor its recall may drop below it.
 */
export function checkBaseline(current: Baseline, baseline: Baseline | undefined): Gate {
  const failures: string[] = [];
  const improvements: string[] = [];
  for (const [d, now] of Object.entries(current.detectors)) {
    const was = baseline?.detectors[d];
    if (was === undefined) {
      failures.push(`${d}: no baseline recorded; run \`pnpm eval --update\` and commit it`);
      continue;
    }
    for (const k of ['precision', 'recall'] as const) {
      const a = was[k];
      const b = now[k];
      if (a === null) {
        if (b !== null) improvements.push(`${d} ${k}: - -> ${fmt(b)}`);
      } else if (b === null || b < a - EPSILON) {
        failures.push(`${d} ${k} dropped: ${fmt(a)} -> ${fmt(b)}`);
      } else if (b > a + EPSILON) {
        improvements.push(`${d} ${k}: ${fmt(a)} -> ${fmt(b)}`);
      }
    }
  }
  return { failures, improvements };
}

function table(r: EvalResult): string[] {
  const rows = [...r.tallies.entries()].sort(([a], [b]) => a.localeCompare(b));
  return [
    '| Detector | Expected | Found | TP | FP | FN | Precision | Recall |',
    '|---|--:|--:|--:|--:|--:|--:|--:|',
    ...rows.map(
      ([d, t]) =>
        `| \`${d}\`${r.detectors.includes(d) ? '' : ' (not implemented)'} | ${t.expected} | ${t.found} | ${t.tp} | ${t.fp} | ${t.fn} | ${fmt(precision(t))} | ${fmt(recall(t))} |`,
    ),
  ];
}

export function evalMarkdown(
  r: EvalResult,
  cases: { name: string; description: string }[],
  dogfood?: Dogfood,
  verified: VerifiedExpectation[] = [],
): string {
  const planted = [...r.tallies.values()].reduce((n, t) => n + t.expected, 0);
  const lines = [
    '# Detector evaluation',
    '',
    '<!-- Generated by `pnpm eval`. Do not edit by hand. -->',
    '',
    `Precision and recall per detector over the synthetic fixture set: ${r.cases} cases in \`fixtures/cases/\`, ${planted} planted findings. A finding counts as found when a finding from the same detector points at the marked event (PLAN.md §5).`,
    '',
    'The fixtures are written alongside the detectors, so these numbers guard against regressions; they are not a measure of accuracy on real sessions (see the dogfood section for that). `pnpm eval` fails if any detector drops below `fixtures/eval/baseline.json`. Known false positives held by the fixtures count against precision.',
    '',
    '## Fixtures',
    '',
    ...table(r),
    '',
    ...(dogfood !== undefined ? dogfoodSection(dogfood) : []),
    '## Expectations found by a detector',
    '',
    'Planted findings are written into `expected.yaml` by hand. These were not planted: the eval reported them as unexpected, and each was checked against the fixture before it was added.',
    '',
    ...(verified.length === 0
      ? ['None.']
      : verified.map((v) => `- \`${v.case}\`, \`${v.detector}\`: ${v.how}`)),
    '',
    '## Misses and false positives',
    '',
  ];
  for (const m of r.knownFalsePositives) {
    lines.push(
      `- known false positive (expected): \`${m.detector}\` at mark \`${m.mark}\` in \`${m.case}\``,
    );
  }
  if (r.missed.length === 0 && r.unexpected.length === 0) {
    if (r.knownFalsePositives.length === 0) lines.push('None.');
  } else {
    for (const m of r.missed)
      lines.push(`- missed: \`${m.detector}\` at mark \`${m.mark}\` in \`${m.case}\``);
    for (const f of r.unexpected)
      lines.push(`- unexpected: \`${f.detector}\` in \`${f.case}\`: ${f.summary}`);
  }
  lines.push('', '## Cases', '', '| Case | What it plants |', '|---|---|');
  for (const c of cases) lines.push(`| \`${c.name}\` | ${c.description} |`);
  return lines.join('\n') + '\n';
}

/** Replaces the README's eval table between its markers. */
export function updateReadme(readme: string, r: EvalResult): string {
  const start = readme.indexOf(README_START);
  const end = readme.indexOf(README_END);
  if (start === -1 || end === -1 || end < start) {
    throw new Error(`README.md needs ${README_START} and ${README_END} markers`);
  }
  const planted = [...r.tallies.values()].reduce((n, t) => n + t.expected, 0);
  const body = [
    README_START,
    '',
    `Over ${r.cases} synthetic fixture cases (${planted} planted findings); details in [docs/EVAL.md](docs/EVAL.md).`,
    '',
    ...table(r),
    '',
  ].join('\n');
  return readme.slice(0, start) + body + readme.slice(end);
}
