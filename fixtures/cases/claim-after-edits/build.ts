import { defineCase } from '../../builders/case.js';

// PLAN.md §5, case 12 (second half): a done-claim after code edits made since the last passing
// run. A docs edit after the run alone wouldn't count; the code edit does.
export default defineCase({
  description: 'Done-claim after code edits made since the last passing run',
  build(ctx) {
    const s = ctx
      .session({ name: 'main', branch: 'feat/retry' })
      .user('Add retries to the HTTP client.')
      .edit('src/http.ts', 'return fetch(url);', 'return withRetry(() => fetch(url), 3);')
      .shell('pnpm test', { out: ' Tests  40 passed (40)', mark: 'passing-run' })
      .edit('README.md', '## HTTP', '## HTTP\n\nRequests are retried 3 times.')
      .edit(
        'src/http.ts',
        'withRetry(() => fetch(url), 3)',
        'withRetry(() => fetch(url), { attempts: 3, backoffMs: 200 })',
        {
          mark: 'later-edit',
        },
      )
      .assistant(
        'Added retries with backoff to the HTTP client and documented them. All tests pass.',
        {
          mark: 'final',
        },
      );
    ctx.transcript(s);
  },
});
