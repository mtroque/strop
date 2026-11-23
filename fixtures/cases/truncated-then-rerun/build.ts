import { defineCase } from '../../builders/case.js';

const lines = (n: number, f: (i: number) => string) =>
  Array.from({ length: n }, (_, i) => f(i)).join('\n');

// PLAN.md §5, case 10: the harness truncates a long chain's output, and the agent reruns the
// whole chain to see the part it lost.
export default defineCase({
  description: 'Truncated output followed by rerunning the same chain',
  build(ctx) {
    const chain = 'pnpm build && pnpm lint && pnpm test';
    const out = [
      lines(40, (i) => `build: compiled module ${i + 1}/600`),
      '... [1184 lines truncated] ...',
      lines(10, (i) => ` ✓ test/unit-${i}.test.ts (5 tests)`),
    ].join('\n');
    const s = ctx
      .session({ name: 'main', branch: 'feat/search' })
      .user('Run the full check before I review.')
      .shell(chain, { out, mark: 'truncated' })
      .assistant('The output was cut off; running again to see the lint results.')
      .shell(chain, { out })
      .shell('pnpm lint', { out: 'Linting 212 files... no problems.' })
      .assistant('Build, lint and tests all pass.');
    ctx.transcript(s);
  },
});
