// `pnpm eval`: builds every fixture case, runs the registered adapters and detectors over it, and
// prints precision and recall per detector (PLAN.md §5). Baseline gating arrives with the first
// detectors in M2.
import { formatEval, runEval } from '../fixtures/eval/run.js';

const result = await runEval();
console.log(formatEval(result));
