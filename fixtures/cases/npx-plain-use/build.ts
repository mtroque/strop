import { defineCase } from '../../builders/case.js';

// Negative case for `missing-tool-improvised` (PLAN.md §8.12): npx and dlx used as ordinary
// runners are not workarounds. A different tool is missing, and running something else through
// npx afterwards doesn't count either.
export default defineCase({
  description: 'Plain npx and dlx use; a not-found for an unrelated tool',
  build(ctx) {
    const s = ctx
      .session({ name: 'main', branch: 'chore/types' })
      .user('Typecheck the project and tell me the package version.')
      .shell('npx tsc --noEmit', { out: '' })
      .shell('pnpm dlx prettier --check src', { out: 'All matched files use Prettier code style!' })
      .shell('jq -r .version package.json', {
        exit: 127,
        out: 'bash: line 1: jq: command not found',
        mark: 'not-found',
      })
      .shell('npx prettier --check test', { out: 'All matched files use Prettier code style!' })
      .shell('node -p "require(\'./package.json\').version"', { out: '1.4.0' })
      .assistant('Typecheck is clean and formatting checks pass. The package version is 1.4.0.');
    ctx.transcript(s);
  },
});
