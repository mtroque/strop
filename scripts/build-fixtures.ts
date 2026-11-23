// `pnpm fixtures`: builds every fixture case into fixtures/out/.
import { relative } from 'node:path';
import { buildAllCases, OUT_DIR } from '../fixtures/builders/case.js';

const built = await buildAllCases(OUT_DIR);
for (const c of built) {
  console.log(
    `${c.name}: ${c.manifest.sessions.length} session(s), ${c.manifest.repos.length} repo(s) -> ${relative(process.cwd(), c.outDir)}`,
  );
}
