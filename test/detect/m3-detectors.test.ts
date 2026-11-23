import { describe, expect, it } from 'vitest';
import { claimedKinds } from '../../src/detect/detectors/done-claim.js';
import { checkKinds } from '../../src/detect/checks.js';
import { FAILURE_TEXT, maskingIn } from '../../src/detect/detectors/masked-failure.js';
import { parseCommand } from '../../src/detect/shell.js';

describe('masked-failure: masking', () => {
  it.each([
    ['git commit -m x 2>&1 | tail -5', 'piped into `tail -5`'],
    ['pnpm add -D esbuild | head -20', 'piped into `head -20`'],
    ['pnpm test 2>&1 | grep -v warn | tail -3', 'piped into `tail -3`'],
    ['pnpm lint || true', 'followed by `|| true`'],
    ['pnpm verify; true', 'followed by `; true`'],
    ['npx vitest run || :', 'followed by `|| :`'],
    ["git commit -F - <<'EOF' 2>&1 | tail -15\nmsg\nEOF", 'piped into `tail -15`'],
  ])('finds %j', (cmd, how) => {
    expect(maskingIn(cmd, [])?.how).toBe(how);
  });

  it.each([
    'git log --oneline | head -3',
    'cat build.log | tail -20',
    'set -o pipefail; pnpm test | tail -5',
    'pnpm test && echo ok',
    'pnpm lint || pnpm lint --fix',
  ])('ignores %j', (cmd) => {
    expect(maskingIn(cmd, [])).toBeUndefined();
  });

  it('uses project check patterns', () => {
    expect(maskingIn('just ci | tail', [])).toBeUndefined();
    expect(maskingIn('just ci | tail', [{ kind: 'verify', regex: /^just ci\b/ }])?.how).toBe(
      'piped into `tail`',
    );
  });

  it.each([
    'husky - commit-msg script failed (code 1)',
    'Error: ERR_PNPM_IGNORED_BUILDS',
    '✖ 2 problems (2 errors, 0 warnings)',
    ' FAIL  test/a.test.ts > b',
    ' Tests  1 failed | 4 passed (5)',
    "src/a.ts(1,1): error TS2322: Type 'x'",
    'Process exited with code 2',
  ])('reads failure text in %j', (text) => {
    expect(FAILURE_TEXT.test(text)).toBe(true);
  });

  it.each([
    ' Tests  48 passed (48)',
    'Found 0 errors.',
    'All matched files use Prettier code style!',
  ])('reads no failure in %j', (text) => {
    expect(FAILURE_TEXT.test(text)).toBe(false);
  });
});

describe('done-claim: claims', () => {
  it.each([
    ['All tests pass.', ['test']],
    ['The test suite is green and lint is clean.', ['test', 'lint']],
    ['Typecheck passes; the build succeeds.', ['typecheck', 'build']],
    ['All checks pass.', ['*']],
    ['Done.', ['*']],
    ['Verified the fix locally.', ['*']],
  ])('reads %j', (text, kinds) => {
    expect(claimedKinds(text)).toEqual(kinds);
  });

  it.each([
    'Tests are not passing yet.',
    "Lint passes, but the tests don't.",
    'The login test passes. The e2e test still fails.',
    'I could not get the build to pass.',
    'Here is the file you asked about.',
    "I'll do the follow-ups first, each verified, then M4.",
    'Next I will run the tests and make sure they pass.',
  ])('reads no claim in %j', (text) => {
    expect(claimedKinds(text)).toEqual([]);
  });
});

describe('check classifier', () => {
  it.each(['pnpm -s verify', 'npm --silent run test', 'pnpm --filter api test', 'pnpm -r lint'])(
    'recognizes %s',
    (cmd) => {
      expect(parseCommand(cmd).flatMap((c) => checkKinds(c)).length).toBeGreaterThan(0);
    },
  );
});
