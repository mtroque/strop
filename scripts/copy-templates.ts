// The ladder's templates (src/ladder/templates/*.mjs) are copied into generated files as they are,
// so dist gets the source files verbatim rather than tsc's re-emitted copies. That keeps a
// generated hook the same whether Strop runs from src or from dist.
import { copyFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const from = join(import.meta.dirname, '..', 'src', 'ladder', 'templates');
const to = join(import.meta.dirname, '..', 'dist', 'ladder', 'templates');
for (const f of readdirSync(from).filter((n) => n.endsWith('.mjs'))) {
  copyFileSync(join(from, f), join(to, f));
}
