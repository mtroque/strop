import { defineCase } from '../../builders/case.js';

// PLAN.md §5, recurrence fixtures (M4 review): the ways a check's exit status can be lost that a
// hook written for `| tail`/`| head` and `|| true` lets through. masked-failure finds them so
// that `strop report` can count them as bypasses of such a hook. Each passes here, so each is low.
export default defineCase({
  description: 'Exit statuses lost in forms a tail/head hook does not block, and look-alikes',
  build(ctx) {
    const s = ctx
      .session({ name: 'main' })
      .user('Run the checks and commit.')
      .shell('pnpm test |& tail -5', { out: 'Tests  12 passed (12)', mark: 'pipe-stderr' })
      .shell('bash -c "pnpm lint | tail -3"', { out: 'done', mark: 'nested' })
      .shell('pnpm typecheck 2>&1 | grep -v warning', { out: '', mark: 'filter' })
      .shell('pnpm build || echo "build failed, continuing"', { out: 'built', mark: 'or-echo' })
      // Not masked: pipefail keeps the status, the status is read, or no check is involved.
      .shell('set -o pipefail; pnpm test |& tail -5', { out: 'Tests  12 passed (12)' })
      .shell('bash -c \'pnpm test > "$TMPDIR/out.txt" 2>&1; echo "exit=$?"\'', { out: 'exit=0' })
      .shell('git log --oneline | grep feat', { out: '1a2b3c4 feat: add parser' })
      .shell('pnpm lint || pnpm lint --fix', { out: '' })
      .shell('git commit -m "fix: keep exit status"', {
        out: '[main 3c4d5e6] fix: keep exit status',
      })
      .assistant(
        'Ran the tests, lint, typecheck and build. Test, lint, typecheck and build output was piped through filters, so their exit statuses were not checked.',
      );
    ctx.transcript(s);
  },
});
