/**
 * Recognizing check, commit and install commands in a simple command (after shell parsing).
 * Used by masked-failure and done-claim. Projects add their own checks in strop.config.yaml.
 */
import { commandName, type SimpleCommand } from './shell.js';

/** A kind of check; `verify` stands for "all checks" (pnpm verify, make check, npm run ci). */
export type CheckKind = 'test' | 'lint' | 'typecheck' | 'build' | 'verify' | (string & {});

export interface CheckRule {
  kind: CheckKind;
  /** Matched against the command's argv joined with spaces. */
  regex: RegExp;
}

// Package-manager flags that may come before the script: pnpm -s verify, npm --silent run test,
// pnpm --filter api test.
const PM_FLAGS = String.raw`(?: (?:-s|--silent|-r|--recursive|-w|--workspace-root|--if-present|(?:--filter|-F|--dir|-C|--prefix)(?:=| )\S+))*`;
const PM = String.raw`(?:pnpm|npm|yarn|bun)${PM_FLAGS}(?: run)?${PM_FLAGS}`;
const RUNNER = String.raw`(?:(?:npx|pnpm exec|pnpm dlx|yarn dlx|bunx|uv run|poetry run|python3? -m)\s+)?`;

export const BUILTIN_CHECKS: readonly CheckRule[] = [
  {
    kind: 'verify',
    regex: new RegExp(
      String.raw`^(?:${PM} (?:verify|check|ci|validate)|make (?:check|verify|ci))\b`,
    ),
  },
  {
    kind: 'test',
    regex: new RegExp(
      String.raw`^(?:${PM} test(?::\S+)?|${RUNNER}(?:vitest|jest|mocha|ava|pytest|playwright test|rspec|phpunit)|go test|cargo test|make test|dotnet test)\b`,
    ),
  },
  {
    kind: 'lint',
    regex: new RegExp(
      String.raw`^(?:${PM} lint(?::\S+)?|${RUNNER}(?:eslint|ruff|flake8|pylint|biome (?:check|lint)|golangci-lint)|cargo clippy|make lint)\b`,
    ),
  },
  {
    kind: 'typecheck',
    regex: new RegExp(
      String.raw`^(?:${PM} (?:typecheck|type-check|tsc|check-types)|${RUNNER}(?:tsc|vue-tsc|mypy|pyright)|cargo check)\b`,
    ),
  },
  {
    kind: 'build',
    regex: new RegExp(String.raw`^(?:${PM} build(?::\S+)?|cargo build|go build|make build)\b`),
  },
];

export function checkKinds(c: SimpleCommand, extra: readonly CheckRule[] = []): CheckKind[] {
  const text = c.argv.join(' ');
  if (text === '') return [];
  const kinds = [...extra, ...BUILTIN_CHECKS].filter((r) => r.regex.test(text)).map((r) => r.kind);
  return [...new Set(kinds)];
}

const GIT_WRITES = new Set(['commit', 'push', 'merge', 'rebase', 'cherry-pick', 'am', 'revert']);

/** A git command that writes history (commit, push, merge, ...), whose hooks may reject it. */
export function isGitWrite(c: SimpleCommand): boolean {
  if (commandName(c) !== 'git') return false;
  const sub = c.argv
    .slice(1)
    .find((a, i, arr) => !a.startsWith('-') && arr[i - 1] !== '-C' && arr[i - 1] !== '-c');
  return sub !== undefined && GIT_WRITES.has(sub);
}

const INSTALL_VERBS: Record<string, readonly string[]> = {
  npm: ['install', 'i', 'ci', 'add'],
  pnpm: ['install', 'i', 'add'],
  yarn: ['install', 'add'],
  bun: ['install', 'i', 'add'],
  pip: ['install'],
  pip3: ['install'],
  uv: ['sync', 'add', 'pip'],
  poetry: ['install', 'add'],
};

/** A package install, whose errors (ERR_…) are easy to miss in long output. */
export function isInstall(c: SimpleCommand): boolean {
  const name = commandName(c);
  const verbs = name !== undefined ? INSTALL_VERBS[name] : undefined;
  return verbs?.includes(c.argv[1] ?? '') ?? false;
}
