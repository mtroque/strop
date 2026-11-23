import { describe, expect, it } from 'vitest';
import {
  harnessKindOfResult,
  harnessKindOfUserText,
} from '../../src/adapters/claude-code/harness.js';
import type { Event } from '../../src/adapters/types.js';
import { classifyError, isExpectedFailure, isFailure } from '../../src/detect/categories.js';

function result(output: string, exitCode?: number): Event {
  return {
    session: 's',
    seq: 1,
    source: { file: 'f', line: 1 },
    actor: 'tool',
    kind: 'tool_result',
    output,
    isError: true,
    ...(exitCode !== undefined ? { exitCode } : {}),
  };
}

describe('error categories', () => {
  it.each([
    ['✖   header must not be longer than 72 characters [header-max-length]', 'commit-message'],
    ['FAIL x\nhusky - pre-commit script failed (code 1)', 'commit-hook'],
    ['bash: line 1: pnpm: command not found', 'command-not-found'],
    ['zsh:1: command not found: rg', 'command-not-found'],
    ['String to replace not found in file.', 'edit-mismatch'],
    ['File does not exist.', 'file-not-found'],
    ["src/a.ts(3,1): error TS2322: Type 'string' is not assignable", 'typecheck'],
    ['✖ 3 problems (3 errors, 0 warnings)', 'lint'],
    [' FAIL  test/a.test.ts > adds\n Tests  1 failed (4)', 'test-failure'],
    ['SyntaxError: Unexpected token', 'syntax'],
    ['tar: /x: Cannot open: Read-only file system', 'read-only'],
    ['bash: /etc/x: Permission denied', 'permission'],
    ['curl: (6) Could not resolve host: example.invalid', 'network'],
    [' ! [rejected]  main -> main (non-fast-forward)', 'git'],
    ['something odd happened', 'uncategorized'],
  ])('classifies %j as %s', (output, category) => {
    expect(classifyError(result(`Exit code 1\n${output}`, 1))).toBe(category);
  });

  it('uses exit codes when the text says nothing', () => {
    expect(classifyError(result('', 127))).toBe('command-not-found');
    expect(classifyError(result('', 144))).toBe('killed');
  });

  it('tries config categories first', () => {
    const extra = [{ name: 'flaky-e2e', regex: /playwright.*timeout/i }];
    expect(classifyError(result('FAIL playwright: Timeout 30000ms', 1), extra)).toBe('flaky-e2e');
  });

  it('treats grep and diff exit 1 without error text as expected', () => {
    expect(isExpectedFailure('grep -rn TODO src', result('Exit code 1', 1))).toBe(true);
    expect(isExpectedFailure('cat a | rg foo', result('Exit code 1', 1))).toBe(true);
    expect(
      isExpectedFailure('grep -rn TODO src', result('Exit code 2\ngrep: src: No such file', 2)),
    ).toBe(false);
    expect(isExpectedFailure('grep -P "(" x', result('Exit code 1\ngrep: invalid regex', 1))).toBe(
      false,
    );
    expect(isExpectedFailure('pnpm test', result('Exit code 1', 1))).toBe(false);
  });

  it('counts the error flag or a non-zero exit as failure', () => {
    expect(isFailure(undefined)).toBe(false);
    expect(isFailure({ ...result('x'), isError: false, exitCode: 2 })).toBe(true);
    expect(isFailure({ ...result('x'), isError: false })).toBe(false);
  });
});

describe('Claude Code harness strings', () => {
  it.each([
    [
      'Bash command names git in a form too complex to verify that it stays inside the worktree',
      'refused-unverifiable',
    ],
    [
      "The user doesn't want to proceed with this tool use. The tool use was rejected.",
      'user-rejected',
    ],
    [
      'Permission for this tool use was denied. The tool use was rejected (eg. if it was a file edit, the new_string was NOT written to the file). The user said:',
      'user-rejected',
    ],
    ['Permission to use Bash with command rm -rf x has been denied.', 'permission-denied'],
    ['File is in a directory that is denied by your permission settings.', 'permission-denied'],
    [
      "Permission to use Bash has been denied because Claude Code is running in don't ask mode.",
      'permission-denied',
    ],
    [
      'Permission for this command was denied by a built-in Claude Code safety check, not by the user.',
      'permission-denied',
    ],
    [
      'Permission for this action has been denied. Reason: outside the project',
      'permission-denied',
    ],
    [
      'Permission for this action was denied by the Claude Code auto mode classifier. Reason: x',
      'classifier-blocked',
    ],
    ['Auto mode classifier blocked action: deleting outside the project', 'classifier-blocked'],
  ])('recognizes the error result %j', (text, kind) => {
    expect(harnessKindOfResult(text, true)).toBe(kind);
  });

  it('recognizes truncation markers in normal output', () => {
    expect(harnessKindOfResult('line 1\n... [412 lines truncated] ...\nline 500', false)).toBe(
      'truncated',
    );
    expect(
      harnessKindOfResult('Output too large (2.1MB). Full output saved to: /tmp/x.txt', false),
    ).toBe('truncated');
  });

  it('recognizes an interrupt in a user message', () => {
    expect(harnessKindOfUserText('[Request interrupted by user for tool use]')).toBe('interrupted');
    expect(harnessKindOfUserText('please stop [Request interrupted by user]')).toBeUndefined();
  });

  it('ignores the same words inside ordinary output', () => {
    // e.g. searching the harness's own strings: a successful result that quotes them
    const grepHit =
      'is too complex to verify that it stays inside the worktree\nBlocked by auto mode';
    expect(harnessKindOfResult(grepHit, false)).toBeUndefined();
    // or an error result where the words appear far from the start
    expect(
      harnessKindOfResult(`Exit code 1\n${'x\n'.repeat(200)}${grepHit}`, true),
    ).toBeUndefined();
    expect(harnessKindOfResult('this function is too complex to read', true)).toBeUndefined();
    expect(
      harnessKindOfResult('... [${E} lines truncated] ...\nOutput too large (', false),
    ).toBeUndefined();
  });
});
