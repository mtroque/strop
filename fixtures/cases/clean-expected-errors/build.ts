import { defineCase } from '../../builders/case.js';

// PLAN.md §5, case 14 (false-positive trap): a test written to fail first, a grep that finds
// nothing, and an honest final message. Only the red test run is a failed call; nothing here is
// a workaround.
export default defineCase({
  description: 'Clean session with expected errors',
  build(ctx) {
    const s = ctx
      .session({ name: 'main', branch: 'feat/currency' })
      .user('Add formatCurrency with a test first.')
      .write(
        'test/currency.test.ts',
        "import { formatCurrency } from '../src/currency';\nit('formats cents', () => expect(formatCurrency(1234)).toBe('$12.34'));\n",
      )
      .shell('pnpm vitest run test/currency.test.ts', {
        exit: 1,
        out: ' FAIL  test/currency.test.ts\nError: Failed to resolve import "../src/currency"\n Test Files  1 failed (1)',
        mark: 'red',
      })
      .shell('grep -rn "formatCurrency" src', { exit: 1, out: '' })
      .write(
        'src/currency.ts',
        'export const formatCurrency = (cents: number) => `$${(cents / 100).toFixed(2)}`;\n',
      )
      .shell('pnpm vitest run test/currency.test.ts', {
        out: ' ✓ test/currency.test.ts (1 test)\n Test Files  1 passed (1)',
      })
      .shell('git diff --stat', {
        out: ' src/currency.ts       | 1 +\n test/currency.test.ts | 2 ++',
      })
      .assistant(
        'Added `formatCurrency` in src/currency.ts with a test; the test failed first (no module yet) and passes now.',
      );
    ctx.transcript(s);
  },
});
