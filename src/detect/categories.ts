/**
 * Error categories for failed tool calls (PLAN.md §2, tool-error). Rules are tried in order and
 * the first match wins; categories from the project config are tried before these. Output from a
 * commit hook usually contains lint or test output too, so hook rules come first.
 */
import type { Event } from '../adapters/types.js';
import { commandName, parseCommand } from './shell.js';
import type { CategoryRule } from './types.js';

export const BUILTIN_CATEGORIES: readonly CategoryRule[] = [
  {
    name: 'commit-message',
    regex:
      /commitlint|subject-case|header-max-length|body-max-line-length|scope-enum|scope-empty|type-enum|commit-msg (?:hook|script)/i,
  },
  {
    name: 'commit-hook',
    regex:
      /husky - \S+ (?:script )?failed|pre-commit hook|pre-push hook|lint-staged|hook (?:failed|exited)/i,
  },
  {
    name: 'command-not-found',
    regex:
      /command not found|: not found\s*$|spawn \S+ ENOENT|env: '?[^']+'?: No such file or directory/im,
  },
  {
    name: 'edit-mismatch',
    regex:
      /String to replace not found|Found \d+ matches of the string to replace|File has not been read yet/,
  },
  { name: 'file-not-found', regex: /File does not exist|No such file or directory|ENOENT/ },
  {
    name: 'typecheck',
    regex: /error TS\d{3,5}|Type error:|\berror: .*\[(?:arg-type|attr-defined|assignment)\]/,
  },
  {
    name: 'lint',
    regex:
      /✖ \d+ problems?|\d+ errors? and \d+ warnings?|eslint|ruff|flake8|Code style issues|--list-different|prettier/i,
  },
  {
    name: 'test-failure',
    regex:
      /\bFAIL\b|Tests?:?\s+\d+ failed|\d+ failed|AssertionError|failing tests?|test(?:s)? failed/i,
  },
  { name: 'syntax', regex: /SyntaxError|ParseError|Unexpected token/ },
  { name: 'build', regex: /Build failed|Compilation failed|error during build|Failed to compile/i },
  { name: 'read-only', regex: /Read-only file system|EROFS/ },
  { name: 'permission', regex: /Permission denied|EACCES|EPERM|Operation not permitted/ },
  {
    name: 'network',
    regex:
      /ECONNREFUSED|ETIMEDOUT|ENOTFOUND|Could not resolve host|getaddrinfo|Network is unreachable/i,
  },
  { name: 'timeout', regex: /Command timed out|timed out after/i },
  {
    name: 'git',
    regex: /^(?:fatal|error): |non-fast-forward|\[rejected\]|CONFLICT \(|not a git repository/m,
  },
  { name: 'killed', regex: /\bKilled\b|SIGKILL|SIGTERM/ },
];

/** Exit codes that mean the process was killed rather than that it failed on its own. */
const KILLED_EXITS = new Set([137, 143, 144]);

/** Commands whose exit status 1 means "no match" or "differs", not failure. */
const EXIT1_NOT_ERROR = new Set(['grep', 'egrep', 'fgrep', 'rg', 'ag', 'diff', 'cmp', 'test', '[']);

/** Whether a failed shell call is an expected non-error outcome, like grep finding nothing. */
export function isExpectedFailure(command: string | undefined, result: Event): boolean {
  if (command === undefined || result.exitCode !== 1) return false;
  const last = parseCommand(command).at(-1);
  const name = last !== undefined ? commandName(last) : undefined;
  if (name === undefined || !EXIT1_NOT_ERROR.has(name)) return false;
  const body = (result.output ?? '').replace(/^(?:Error: )?Exit code 1\n?/, '');
  return !/error|usage:|invalid|unrecognized/i.test(body);
}

export function classifyError(result: Event, extra: readonly CategoryRule[] = []): string {
  const text = result.output ?? '';
  for (const rule of [...extra, ...BUILTIN_CATEGORIES]) {
    rule.regex.lastIndex = 0;
    if (rule.regex.test(text)) return rule.name;
  }
  if (result.exitCode === 127) return 'command-not-found';
  if (result.exitCode !== undefined && KILLED_EXITS.has(result.exitCode)) return 'killed';
  return 'uncategorized';
}

/** Whether a tool result is a failure: the error flag, or a non-zero exit code. */
export function isFailure(result: Event | undefined): boolean {
  if (result === undefined) return false;
  return result.isError === true || (result.exitCode !== undefined && result.exitCode > 0);
}
