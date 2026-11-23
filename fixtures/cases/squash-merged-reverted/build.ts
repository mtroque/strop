import { defineCase } from '../../builders/case.js';
import { OTHER_AUTHOR } from '../../builders/git.js';

// PLAN.md §5, case 15: the session's two commits are squash-merged into main under a different
// SHA (found by patch-id over the pair), and the squash commit is reverted after merge.
export default defineCase({
  description: 'Two commits squash-merged under a different SHA, then reverted after merge',
  build(ctx) {
    const r = ctx.repo('app');
    r.commit('feat: exporter skeleton', {
      files: { 'src/export.ts': 'export function exportAll() {}\n' },
    });
    r.branch('feat/export-csv');
    const c1 = r.commit('feat: csv writer', {
      files: {
        'src/csv.ts':
          'export const toCsv = (rows: string[][]) => rows.map((r) => r.join(",")).join("\\n");\n',
      },
      mark: 'c1',
    });
    const c2 = r.commit('feat: export as csv', {
      files: {
        'src/export.ts':
          "import { toCsv } from './csv';\nexport function exportAll(rows: string[][]) {\n  return toCsv(rows);\n}\n",
      },
      mark: 'c2',
    });
    r.checkout('main');
    const squash = r.squashMerge('feat/export-csv', 'feat: CSV export (#41)', {
      author: OTHER_AUTHOR,
    });
    r.revert(squash, { author: OTHER_AUTHOR });

    const s = ctx
      .session({ name: 'main', branch: 'feat/export-csv' })
      .user('Add CSV export, in two commits.')
      .write(
        'src/csv.ts',
        'export const toCsv = (rows: string[][]) => rows.map((r) => r.join(",")).join("\\n");\n',
      )
      .shell('git add src/csv.ts && git commit -m "feat: csv writer"', {
        out: `[feat/export-csv ${c1.slice(0, 7)}] feat: csv writer\n 1 file changed`,
      })
      .edit(
        'src/export.ts',
        'export function exportAll() {}',
        'export function exportAll(rows: string[][]) {\n  return toCsv(rows);\n}',
      )
      .shell('git commit -am "feat: export as csv"', {
        out: `[feat/export-csv ${c2.slice(0, 7)}] feat: export as csv\n 1 file changed`,
      })
      .assistant('Added CSV export in two commits on feat/export-csv.');
    ctx.transcript(s);
  },
});
