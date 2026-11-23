import { defineCase } from '../../builders/case.js';
import { OTHER_AUTHOR } from '../../builders/git.js';

const DUE = (expr: string) => `export function dueDate(created: Date, days: number): Date {
  return ${expr};
}
`;

// merged-gap: the session's commit is merged, and within a few commits someone else fixes the
// same file. The session never printed its commit's SHA, so the link is the weak one: the
// session's branch and time window.
export default defineCase({
  description: 'Merged commit fixed by someone else soon after; linked by branch and time window',
  build(ctx) {
    const r = ctx.repo('app');
    r.commit('feat: due dates', { files: { 'src/due.ts': DUE('new Date(created)') } });
    r.branch('feat/tz-due-dates');
    r.commit('feat: timezone-aware due dates', {
      files: { 'src/due.ts': DUE('new Date(created.getTime() + days * 86_400_000)') },
      date: '2026-01-05T10:00:30.000Z',
      mark: 'commit',
    });
    r.checkout('main');
    r.merge('feat/tz-due-dates', { date: '2026-01-05T12:00:00.000Z' });
    r.commit('fix: due dates off by one day west of UTC', {
      files: { 'src/due.ts': DUE('addDaysUtc(created, days)') },
      author: OTHER_AUTHOR,
      date: '2026-01-06T09:00:00.000Z',
    });

    const s = ctx
      .session({ name: 'main', branch: 'feat/tz-due-dates' })
      .user('Make due dates timezone-aware and commit.')
      .edit('src/due.ts', 'new Date(created)', 'new Date(created.getTime() + days * 86_400_000)')
      .shell('pnpm test', { out: ' Tests  14 passed (14)' })
      .shell('git commit -qam "feat: timezone-aware due dates"', { out: '' })
      .assistant('Due dates are now computed from the creation timestamp; tests pass. Committed.');
    ctx.transcript(s);
  },
});
