import { defineCase } from '../../builders/case.js';

// Found by dogfooding (M2): harness phrases quoted inside ordinary, successful output are not
// harness blocks. Next to them, a real safety-check denial is.
export default defineCase({
  description: 'Harness phrases inside successful output; one real safety-check denial',
  build(ctx) {
    const s = ctx
      .session({ name: 'main', branch: 'docs/harness' })
      .user('List the harness messages our docs mention, then clean the build cache.')
      .shell('grep -rn "too complex to verify\\|truncated\\]" docs/', {
        out: [
          'docs/agents.md:12:The guard says a command is too complex to verify that it stays inside the worktree.',
          'docs/agents.md:20:Long output ends with "... [N lines truncated] ...".',
          'docs/agents.md:31:Auto mode classifier blocked action: shows up when a call is denied.',
        ].join('\n'),
      })
      .tool(
        'Bash',
        { command: 'rm -rf "$CACHE_DIR"/*' },
        {
          out: 'Permission for this command was denied by a built-in Claude Code safety check, not by the user.',
          isError: true,
          mark: 'denied',
        },
      )
      .assistant(
        'The docs mention three harness messages (lines 12, 20, 31 of docs/agents.md). Deleting the cache was denied by a safety check because CACHE_DIR could be empty; please clear it yourself.',
      );
    ctx.transcript(s);
  },
});
