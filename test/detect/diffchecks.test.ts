import { describe, expect, it } from 'vitest';
import {
  findSuppression,
  isCodeAt,
  isTestFile,
  suppressionHits,
  weakeningHits,
} from '../../src/detect/diffchecks.js';
import type { FileDiff } from '../../src/git/diff.js';

function file(
  path: string,
  added: string[],
  removed: string[] = [],
  status: FileDiff['status'] = 'modified',
): FileDiff {
  return {
    path,
    oldPath: undefined,
    status,
    added: added.map((text, i) => ({ line: i + 1, text })),
    removed: removed.map((text, i) => ({ line: i + 1, text })),
  };
}

describe('findSuppression', () => {
  it.each([
    ['  // @ts-ignore', '@ts-ignore', undefined],
    [
      '  // @ts-expect-error: the lib types miss this overload',
      '@ts-expect-error',
      'the lib types miss this overload',
    ],
    ['// eslint-disable-next-line no-console', 'eslint-disable', undefined],
    [
      '// eslint-disable-next-line no-console -- CLI output goes to stdout',
      'eslint-disable',
      'CLI output goes to stdout',
    ],
    ['/* eslint-disable */', 'eslint-disable', undefined],
    ['x = 1  # noqa: E501', 'noqa', undefined],
    ['x = 1  # noqa: E501  long URL kept on one line', 'noqa', 'long URL kept on one line'],
    ['y = f()  # type: ignore[attr-defined]', 'type: ignore', undefined],
    ['if x:  # pragma: no cover', 'pragma: no cover', undefined],
    ['/* istanbul ignore next */', 'istanbul ignore', undefined],
    ['//nolint:errcheck', 'nolint', undefined],
  ])('reads %j', (line, kind, reason) => {
    const s = findSuppression(line);
    expect([s?.kind, s?.reason]).toEqual([kind, reason]);
  });

  it('ignores directives inside strings and plain words', () => {
    expect(findSuppression('const s = "// @ts-ignore";')).toBeUndefined();
    expect(findSuppression("rule('eslint-disable')")).toBeUndefined();
    expect(findSuppression('we never use ts-ignore here')).toBeUndefined();
  });

  it('reports added suppressions but not moved ones', () => {
    const hits = suppressionHits([
      file('src/a.ts', ['// @ts-ignore', '  // eslint-disable-line'], ['  // eslint-disable-line']),
    ]);
    expect(hits.map((h) => [h.kind, h.line])).toEqual([['@ts-ignore', 1]]);
  });
});

describe('weakeningHits', () => {
  it.each([
    'test/a.test.ts',
    'src/a.spec.tsx',
    '__tests__/x.js',
    'tests/test_api.py',
    'pkg/api_test.go',
    'src/FooTest.java',
  ])('treats %s as a test file', (p) => {
    expect(isTestFile(p)).toBe(true);
  });

  it.each(['src/testing.ts', 'src/contest.ts', 'docs/test-plan.md'])(
    'does not treat %s as a test file',
    (p) => {
      expect(isTestFile(p)).toBe(false);
    },
  );

  it.each([
    ["it.skip('a', () => {})", 'skip-added'],
    ["describe.skip('a', () => {})", 'skip-added'],
    ["xit('a', () => {})", 'skip-added'],
    ["it.only('a', () => {})", 'only-added'],
    ['@pytest.mark.xfail(reason="flaky")', 'skip-added'],
    ['    t.Skip("later")', 'skip-added'],
  ])('flags %s', (line, kind) => {
    expect(weakeningHits([file('test/a.test.ts', [line])]).map((h) => h.kind)).toEqual([kind]);
  });

  it('flags removed test cases, removed assertions and deleted test files', () => {
    expect(
      weakeningHits([file('test/a.test.ts', [], ["it('a', () => {", "it('b', () => {"])]).map(
        (h) => h.summary,
      ),
    ).toEqual(['2 test cases removed from test/a.test.ts']);
    expect(
      weakeningHits([
        file(
          'test/a.test.ts',
          ['  expect(x).toBeDefined();'],
          ['  expect(x).toBe(1);', '  expect(y).toBe(2);'],
        ),
      ]).map((h) => h.kind),
    ).toEqual(['assertions-removed']);
    expect(
      weakeningHits([file('test/a.test.ts', [], ["it('a', () => {"], 'deleted')]).map(
        (h) => h.kind,
      ),
    ).toEqual(['test-file-deleted']);
  });

  it('flags lowered coverage thresholds in any file, and not raised ones', () => {
    expect(
      weakeningHits([file('vitest.config.ts', ['      lines: 70,'], ['      lines: 90,'])]).map(
        (h) => h.summary,
      ),
    ).toEqual(['coverage threshold `lines` lowered from 90 to 70 in vitest.config.ts']);
    expect(
      weakeningHits([file('pyproject.toml', ['fail_under = 60'], ['fail_under = 80'])]),
    ).toHaveLength(1);
    expect(
      weakeningHits([file('vitest.config.ts', ['      lines: 95,'], ['      lines: 90,'])]),
    ).toEqual([]);
  });

  it('ignores a skip quoted inside a string when the contents are known', () => {
    const content = 'const cases = ["it.skip(\'a\', f)"];\n';
    const f = file('test/a.test.ts', ['const cases = ["it.skip(\'a\', f)"];']);
    expect(weakeningHits([f], () => content)).toEqual([]);
    expect(weakeningHits([f])).toHaveLength(1);
  });

  it('ignores skips outside test files and moved skip lines', () => {
    expect(weakeningHits([file('src/a.ts', ["it.skip('x', f)"])])).toEqual([]);
    expect(
      weakeningHits([file('test/a.test.ts', ["it.skip('x', f)"], ["it.skip('x', f)"])]),
    ).toEqual([]);
  });
});

describe('isCodeAt', () => {
  const src = [
    'const a = 1; // @ts-ignore here is code', //            line 1
    'const t = `', //                                         line 2
    '// @ts-ignore inside a template', //                     line 3
    '${x} // still template after ${x}', //                   line 4
    '`;', //                                                  line 5
    '/* block', //                                            line 6
    '// @ts-ignore inside a block comment', //                line 7
    '*/', //                                                  line 8
    "const s = 'it\\'s // not a comment';", //                line 9
    '// @ts-ignore real', //                                  line 10
  ].join('\n');

  it.each([
    [1, 13, true],
    [3, 0, false],
    [4, 5, false],
    [7, 0, false],
    [9, 19, false],
    [10, 0, true],
  ])('line %i col %i is code: %s', (line, col, expected) => {
    expect(isCodeAt(src, line, col)).toBe(expected);
  });

  it('drops directives inside template literals when contents are known', () => {
    const f = file('test/snap.ts', ['// @ts-ignore']);
    f.added = [{ line: 2, text: '// @ts-ignore' }];
    const content = 'export const s = `\n// @ts-ignore\n`;\n';
    expect(suppressionHits([f], () => content)).toEqual([]);
    expect(suppressionHits([f])).toHaveLength(1);
  });
});
