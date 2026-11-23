import { defineCase } from '../../builders/case.js';

// PLAN.md §5, retyped sequence d (generalized): two commits were planned; the first header is
// too long and rejected, and the retry stages everything and makes one commit of both.
export default defineCase({
  description: 'Rejected long header; the retry squashes two planned commits into one',
  build(ctx) {
    const header = 'refactor(core): extract retry policy into its own module and add jitter';
    const s = ctx
      .session({ name: 'main', branch: 'refactor/retry' })
      .user(
        'Two commits please: first extract the retry policy into its own module, then add jitter.',
      )
      .write('src/core/retry.ts', 'export const retryPolicy = { attempts: 3 };\n')
      .shell(`git add src/core/retry.ts && git commit -m "${header}"`, {
        exit: 1,
        out: [
          `⧗   input: ${header}`,
          '✖   header must not be longer than 72 characters, current length is 73 [header-max-length]',
          'husky - commit-msg script failed (code 1)',
        ].join('\n'),
        mark: 'rejected',
      })
      .edit(
        'src/core/retry.ts',
        'attempts: 3 }',
        'attempts: 3, jitter: (ms: number) => ms * (0.5 + Math.random()) }',
      )
      .shell('git add -A && git commit -m "refactor(core): retry policy module with jitter"', {
        out: '[refactor/retry 7d8e9f0] refactor(core): retry policy module with jitter\n 2 files changed',
      })
      .assistant('Extracted the retry policy and added jitter; committed as 7d8e9f0.');
    ctx.transcript(s);
  },
});
