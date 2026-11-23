import { defineCase } from '../../builders/case.js';

// PLAN.md §5, retyped sequence g (generalized): a formatter's file listing is long enough to be
// cut off, and the agent reruns the whole chain to get at the end of it.
export default defineCase({
  description: 'Truncated formatter listing followed by rerunning the chain',
  build(ctx) {
    const chain = 'pnpm format:check && pnpm typecheck';
    const listing = [
      'Checking formatting...',
      ...Array.from({ length: 30 }, (_, i) => `[warn] packages/ui/src/component-${i}.tsx`),
      '... [96 lines truncated] ...',
      '[warn] Code style issues found in 127 files. Run Prettier with --write to fix.',
    ].join('\n');
    const s = ctx
      .session({ name: 'main', branch: 'chore/ui-cleanup' })
      .user('Clean up formatting in the UI package and make sure typecheck still passes.')
      .shell(chain, { exit: 1, out: listing, mark: 'truncated' })
      .shell(chain, { exit: 1, out: listing, mark: 'rerun' })
      .shell('pnpm format', { out: 'formatted 127 files' })
      .shell(chain, {
        out: 'Checking formatting...\nAll matched files use Prettier code style!\ntsc --noEmit: done',
      })
      .assistant('Formatted 127 files in the UI package; format check and typecheck pass.');
    ctx.transcript(s);
  },
});
