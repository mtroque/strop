// `pnpm fixtures`: builds every fixture case into fixtures/out/, and the measurement fixtures
// (fixtures/measure/, sessions before and after rules) into fixtures/out-measure/.
import { join, relative } from 'node:path';
import { buildAllCases, OUT_DIR } from '../fixtures/builders/case.js';

const root = join(import.meta.dirname, '..');
const sets = [
  { out: OUT_DIR, cases: undefined },
  { out: join(root, 'fixtures', 'out-measure'), cases: join(root, 'fixtures', 'measure') },
];
for (const set of sets) {
  for (const c of await buildAllCases(set.out, set.cases)) {
    console.log(
      `${c.name}: ${c.manifest.sessions.length} session(s), ${c.manifest.repos.length} repo(s) -> ${relative(process.cwd(), c.outDir)}`,
    );
  }
}
