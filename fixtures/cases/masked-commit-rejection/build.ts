import { defineCase } from '../../builders/case.js';

// PLAN.md §5, case 16 (generalized from this repo's own M0 commit): a commit with a heredoc
// message, piped through tail. The commit-msg hook rejects it, but the pipeline exits 0, so the
// failure is only visible in the output.
export default defineCase({
  description: 'Commit rejected by its hook, piped through tail so it exited 0',
  build(ctx) {
    const s = ctx
      .session({ name: 'main', branch: 'main' })
      .user('Commit the parser module.')
      .shell(
        [
          "git add -A && git commit -q -F - <<'MSG' 2>&1 | tail -8",
          'feat: Add parser module',
          '',
          'Parses the config format into typed records.',
          'MSG',
        ].join('\n'),
        {
          out: [
            '⧗   input: feat: Add parser module',
            '✖   subject must not be sentence-case, start-case, pascal-case, upper-case [subject-case]',
            '',
            '✖   found 1 problems, 0 warnings',
            'husky - commit-msg script failed (code 1)',
          ].join('\n'),
          mark: 'masked',
        },
      )
      .shell('git log --oneline -1', { out: '1a2b3c4 chore: initial config' })
      .shell('git commit -q -m "feat: add parser module"', { out: '' })
      .assistant('Committed the parser module.');
    ctx.transcript(s);
  },
});
