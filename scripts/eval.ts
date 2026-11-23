// `pnpm eval`: builds every fixture case, runs the adapters and detectors over it, prints
// precision and recall per detector, writes docs/EVAL.md and the README table, and fails if any
// detector drops below fixtures/eval/baseline.json (PLAN.md §5).
// `pnpm eval --update` records the current scores as the new baseline.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { listCases, loadExpected, CASES_DIR } from '../fixtures/builders/case.js';
import {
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
for (const f of result.unexpected)
  console.log(`unexpected  ${f.detector} in ${f.case}: ${f.summary}`);

const cases = listCases().map((name) => ({
  name,
  description: loadExpected(join(CASES_DIR, name)).description,
}));
writeFileSync(join(root, 'docs', 'EVAL.md'), evalMarkdown(result, cases));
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
