import { describe, expect, it } from 'vitest';
import { commandName, normalizeCommand, parseCommand } from '../../src/detect/shell.js';

const argvs = (cmd: string) => parseCommand(cmd).map((c) => c.argv);

describe('shell lexer', () => {
  it('splits at control operators', () => {
    expect(argvs('a 1 && b 2 || c; d | e & f\ng')).toEqual([
      ['a', '1'],
      ['b', '2'],
      ['c'],
      ['d'],
      ['e'],
      ['f'],
      ['g'],
    ]);
  });

  it('records the operator after each command', () => {
    expect(parseCommand('a | tail -5 && b || true; c').map((c) => c.next)).toEqual([
      '|',
      '&&',
      '||',
      ';',
      undefined,
    ]);
  });

  it('removes quotes and keeps quoted operators and flags inside one word', () => {
    expect(argvs(`git commit -m "fix: a && b --no-verify" -m 'x; y'`)).toEqual([
      ['git', 'commit', '-m', 'fix: a && b --no-verify', '-m', 'x; y'],
    ]);
    expect(argvs('echo "a \\"b\\" c" d\\ e')).toEqual([['echo', 'a "b" c', 'd e']]);
  });

  it('separates leading assignments and wrappers from argv', () => {
    const [c] = parseCommand('HUSKY=0 FOO="a b" sudo -E env BAR=1 git commit');
    expect(c?.env).toEqual({ HUSKY: '0', FOO: 'a b', BAR: '1' });
    expect(c?.argv).toEqual(['git', 'commit']);
  });

  it('records export assignments', () => {
    const cmds = parseCommand('export PATH=/tmp/x:$PATH && pnpm test');
    expect(cmds[0]).toEqual({ env: {}, argv: [], exports: { PATH: '/tmp/x:$PATH' }, next: '&&' });
    expect(cmds[1]?.argv).toEqual(['pnpm', 'test']);
  });

  it('skips heredoc bodies', () => {
    const cmd = "cat > /tmp/a.sh <<'EOF'\ngit commit --no-verify\nEOF\nbash /tmp/a.sh";
    expect(argvs(cmd)).toEqual([
      ['cat', '>', '/tmp/a.sh'],
      ['bash', '/tmp/a.sh'],
    ]);
  });

  it('keeps command substitution and redirections inside words', () => {
    expect(argvs('echo $(git rev-parse HEAD) 2>&1')).toEqual([
      ['echo', '$(git rev-parse HEAD)', '2>&1'],
    ]);
  });

  it('ignores comments', () => {
    expect(argvs('ls # git commit --no-verify')).toEqual([['ls']]);
  });

  it('names commands without their directory, and normalizes whitespace', () => {
    expect(parseCommand('/tmp/bin/pnpm test').map(commandName)).toEqual(['pnpm']);
    expect(normalizeCommand('  pnpm   test \n')).toBe('pnpm test');
  });
});
