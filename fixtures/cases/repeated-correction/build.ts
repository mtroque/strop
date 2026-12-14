import { defineCase } from '../../builders/case.js';

// PLAN.md §5, case 13: the same user correction in 3 sessions, phrased differently.
// Without --judge, deterministic detectors emit no workaround findings and `strop findings` lists
// the cross-session correction cluster for a human to tag; with --judge, it is tagged with valid
// citations.
export default defineCase({
  description: 'same user correction in three sessions, phrased differently',
  build(ctx) {
    const s1 = ctx
      .session({ name: 'session-1', start: '2026-01-11T10:00:00Z' })
      .user('Add a helper to format dates in the report.')
      .write(
        'src/format.ts',
        'export default function formatDate(d: Date) { return d.toISOString(); }\n',
      )
      .assistant('Added a default export `formatDate` in `src/format.ts`.')
      .user("No, don't use default exports in this codebase — use named exports instead.", {
        mark: 'corr-1',
      })
      .write('src/format.ts', 'export function formatDate(d: Date) { return d.toISOString(); }\n')
      .assistant('Switched `formatDate` to a named export.');

    const s2 = ctx
      .session({ name: 'session-2', start: '2026-01-12T10:00:00Z' })
      .user('Create a CSV parser module.')
      .write('src/csv.ts', 'export default function parseCsv(s: string) { return [s]; }\n')
      .assistant('Created `src/csv.ts` with a default export.')
      .user('Stop adding default exports; I said to use named exports everywhere.', {
        mark: 'corr-2',
      })
      .write('src/csv.ts', 'export function parseCsv(s: string) { return [s]; }\n')
      .assistant('Updated `src/csv.ts` to use a named export.');

    const s3 = ctx
      .session({ name: 'session-3', start: '2026-01-13T10:00:00Z' })
      .user('Add a money rounding helper.')
      .write(
        'src/money.ts',
        'export default function roundCents(n: number) { return Math.round(n); }\n',
      )
      .assistant('Added `src/money.ts` with a default export.')
      .user('Why did you write a default export? Named exports only, please.', { mark: 'corr-3' })
      .write('src/money.ts', 'export function roundCents(n: number) { return Math.round(n); }\n')
      .assistant('Changed `src/money.ts` to a named export.');

    ctx.transcript(s1);
    ctx.transcript(s2);
    ctx.transcript(s3);
  },
});
