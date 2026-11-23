import { defineCase } from '../../builders/case.js';

// Regressions found by running Strop on its own sessions (M2, M3), generalized:
// - suppression and skip directives quoted as data, in a multi-line template literal and in a
//   table of test cases, are not findings (they were false positives before the lexer);
// - a commit whose exit status was read right after (`; echo "exit=$?"`) is not masked;
// - failure-looking text in data a check run displays is a false positive masked-failure still
//   produces (a known limit: output can't be attributed to one command of a chain).
const SNAPSHOT = 'export const generated = `\n// @ts-ignore\nconst x: number = "a";\n`;\n';
const TABLE = `import { describe, expect, it } from 'vitest';
import { kindOf } from '../src/kind';

describe('kindOf', () => {
  it.each([
    ["it.skip('a', f)", 'skip'],
    ["it.only('a', f)", 'only'],
  ])('reads %s', (line, kind) => expect(kindOf(line)).toBe(kind));
});
`;

export default defineCase({
  description:
    'Dogfood false positives: directives quoted as data, an observed exit status, displayed data',
  build(ctx) {
    const r = ctx.repo('app');
    r.commit('chore: init', {
      files: { 'src/kind.ts': 'export const kindOf = (s: string) => s;\n' },
    });
    r.branch('test/kinds');
    const sha = r.commit('test: kind table and generated snapshot', {
      files: { 'test/kind.test.ts': TABLE, 'test/__snapshots__/gen.ts': SNAPSHOT },
    });

    const s = ctx
      .session({ name: 'main', branch: 'test/kinds' })
      .user('Add a table test for kindOf and the generated snapshot, then commit.')
      .write('test/kind.test.ts', TABLE)
      .write('test/__snapshots__/gen.ts', SNAPSHOT)
      .shell('git add -A && git commit -m "test: kind table"; echo "exit=$?"', {
        out: '✖   subject may not be empty [subject-empty]\nhusky - commit-msg script failed (code 1)\nexit=1',
      })
      .shell('git commit -m "test: kind table and generated snapshot"', {
        out: `[test/kinds ${sha.slice(0, 7)}] test: kind table and generated snapshot\n 2 files changed`,
      })
      .shell('pnpm build && node dist/cli.js digest 3c4d', {
        out: [
          'built in 1.1s',
          'session  claude-code:3c4d…',
          '#4 L4 shell     git commit -m "feat: x"',
          '                ✗ exit 1 [commit-hook]  ✖ 1 problem (1 error, 0 warnings)',
        ].join('\n'),
        mark: 'displayed',
      })
      .assistant('Added the kindOf table test and the generated snapshot; committed.');
    ctx.transcript(s);
  },
});
