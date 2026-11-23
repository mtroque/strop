// `pnpm eval`: builds every fixture case, runs the adapters and detectors over it, prints
// precision and recall per detector, writes docs/EVAL.md and the README table, and fails if any
// detector drops below fixtures/eval/baseline.json (PLAN.md §5).
// `pnpm eval --update` records the current scores as the new baseline.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { listCases, loadExpected, CASES_DIR } from '../fixtures/builders/case.js';
import { parse as parseYaml } from 'yaml';
import {
  Dogfood,
  checkBaseline,
  currentScores,
  evalMarkdown,
  readBaseline,
  updateReadme,
  writeBaseline,
} from '../fixtures/eval/report.js';
import { formatEval, runEval } from '../fixtures/eval/run.js';

const root = join(import.meta.dirname, '..');
const baselineFile = join(root, 'fixtures', 'eval', 'baseline.json');
const update = process.argv.includes('--update');

const result = await runEval();
console.log(formatEval(result));

for (const m of result.missed)
  console.log(`missed      ${m.detector} at mark "${m.mark}" in ${m.case}`);
for (const m of result.knownFalsePositives)
  console.log(
    `known FP    ${m.detector} at mark "${m.mark}" in ${m.case} (expected; counted as a false positive)`,
  );
for (const m of result.noLongerFiring)
  console.log(
    `fixed FP    ${m.detector} at mark "${m.mark}" in ${m.case} no longer fires; update expected.yaml`,
  );
for (const f of result.unexpected)
  console.log(`unexpected  ${f.detector} in ${f.case}: ${f.summary}`);

const expectations = listCases().map((name) => ({
  name,
  expected: loadExpected(join(CASES_DIR, name)),
}));
const cases = expectations.map(({ name, expected }) => ({
  name,
  description: expected.description,
}));
const verified = expectations.flatMap(({ name, expected }) =>
  expected.findings.flatMap((f) =>
    f.verifiedFromDetector !== undefined
      ? [{ case: name, detector: f.detector, how: f.verifiedFromDetector }]
      : [],
  ),
);
const dogfood = Dogfood.parse(
  parseYaml(readFileSync(join(root, 'fixtures', 'eval', 'dogfood.yaml'), 'utf8')),
);
writeFileSync(join(root, 'docs', 'EVAL.md'), evalMarkdown(result, cases, dogfood, verified));
const readmeFile = join(root, 'README.md');
writeFileSync(readmeFile, updateReadme(readFileSync(readmeFile, 'utf8'), result));

const current = currentScores(result);
if (update) {
  writeBaseline(baselineFile, current);
  console.log(`\nbaseline    recorded in fixtures/eval/baseline.json`);
} else {
  const gate = checkBaseline(current, readBaseline(baselineFile));
  for (const i of gate.improvements)
    console.log(`improved    ${i} (run \`pnpm eval --update\` to record)`);
  if (gate.failures.length > 0) {
    console.log('');
    for (const f of gate.failures) console.log(`FAIL        ${f}`);
    process.exitCode = 1;
  } else {
    console.log('\nbaseline    no detector below its recorded precision or recall');
  }
}
