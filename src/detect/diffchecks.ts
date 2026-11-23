/**
 * Checks over diffs, shared by the git-side detectors (on linked commits) and `strop check` (on
 * the index, the working tree or a range): new suppression comments, and weakened tests.
 */
import type { FileDiff } from '../git/diff.js';

export interface Suppression {
  kind: string;
  /** The explanation written after the directive, if any. */
  reason: string | undefined;
  /** Column (0-based) where the comment holding the directive starts. */
  column: number;
}

/** Comment markers, then the directive. Each needs to be in a comment, not a string. */
const DIRECTIVES: readonly { kind: string; regex: RegExp }[] = [
  { kind: 'eslint-disable', regex: /(?:\/\/|\/\*)\s*(eslint-disable(?:-next-line|-line)?)\b/ },
  { kind: '@ts-ignore', regex: /(?:\/\/|\/\*)\s*(@ts-ignore)\b/ },
  { kind: '@ts-expect-error', regex: /(?:\/\/|\/\*)\s*(@ts-expect-error)\b/ },
  { kind: '@ts-nocheck', regex: /(?:\/\/|\/\*)\s*(@ts-nocheck)\b/ },
  { kind: 'istanbul ignore', regex: /(?:\/\/|\/\*)\s*(istanbul ignore)\b/ },
  { kind: 'c8 ignore', regex: /(?:\/\/|\/\*)\s*(c8 ignore)\b/ },
  { kind: 'nolint', regex: /\/\/\s*(nolint)\b/ },
  { kind: 'noqa', regex: /#\s*(noqa)\b/i },
  { kind: 'type: ignore', regex: /#\s*(type:\s*ignore)\b/ },
  { kind: 'pragma: no cover', regex: /#\s*(pragma:\s*no cover)\b/ },
  { kind: 'pylint: disable', regex: /#\s*(pylint:\s*disable)\b/ },
];

/** Whether position i of a line is inside a string literal (an odd count of a quote before it). */
function inString(line: string, i: number): boolean {
  const before = line.slice(0, i).replace(/\\./g, '');
  return ['"', "'", '`'].some((q) => before.split(q).length % 2 === 0);
}

/** Directives followed by codes (rule names, error codes) before any explanation. */
const TAKES_CODES = new Set(['noqa', 'type: ignore', 'pylint: disable', 'nolint']);

/** The explanation after a directive and its codes, if it has one of a few words. */
function reasonAfter(kind: string, rest: string): string | undefined {
  let r = rest.replace(/\*\/\s*$/, '').trim();
  if (kind === 'eslint-disable') {
    // The directive, its rule names, then two dashes and the reason.
    const i = r.indexOf('--');
    r = i === -1 ? '' : r.slice(i + 2);
  } else if (TAKES_CODES.has(kind)) {
    // type: ignore[code], noqa: E501,F401, pylint: disable=rule, nolint:lll
    r = r.replace(/^\[[^\]]*\]/, '').replace(/^[:=]\s*[\w-]+(?:\s*,\s*[\w-]+)*/, '');
  }
  r = r.replace(/^[\s:#,=-]+/, '').trim();
  return /[A-Za-z].{6,}/.test(r) ? r : undefined;
}

export function findSuppression(line: string): Suppression | undefined {
  for (const d of DIRECTIVES) {
    const m = d.regex.exec(line);
    if (m === null || inString(line, m.index)) continue;
    const rest = line.slice(m.index + m[0].length);
    return { kind: d.kind, reason: reasonAfter(d.kind, rest), column: m.index };
  }
  return undefined;
}

export interface SuppressionHit extends Suppression {
  path: string;
  line: number;
  text: string;
}

/** Suppressions on added lines that aren't just moved (the same line removed in that file). */
const JS_LIKE = /\.(?:[cm]?[jt]sx?|vue|svelte|astro)$/;

/**
 * Whether a position in a JS-like source is plain code, as opposed to inside a string, a
 * template literal or a comment. A small lexer from the start of the file; enough to tell a real
 * suppression comment from one quoted inside a multi-line template literal (fixtures, snapshots).
 */
export function isCodeAt(content: string, line: number, column: number): boolean {
  let state: 'code' | 'sq' | 'dq' | 'tpl' | 'line' | 'block' = 'code';
  const braces: number[] = []; // template `${` nesting: brace depth at entry
  let depth = 0;
  let ln = 1;
  let col = 0;
  for (let i = 0; i < content.length; i++) {
    if (ln === line && col === column) return state === 'code';
    const c = content.charAt(i);
    const next = content.charAt(i + 1);
    if (c === '\n') {
      ln += 1;
      col = 0;
      if (state === 'line') state = 'code';
      if (ln > line) return false;
      continue;
    }
    col += 1;
    switch (state) {
      case 'code':
        if (c === '/' && next === '/') state = 'line';
        else if (c === '/' && next === '*') state = 'block';
        else if (c === "'") state = 'sq';
        else if (c === '"') state = 'dq';
        else if (c === '`') state = 'tpl';
        else if (c === '{') depth += 1;
        else if (c === '}') {
          if (braces.length > 0 && braces.at(-1) === depth) {
            braces.pop();
            state = 'tpl';
          } else depth -= 1;
        }
        break;
      case 'sq':
      case 'dq':
        if (c === '\\') {
          i += 1;
          col += 1;
        } else if ((state === 'sq' && c === "'") || (state === 'dq' && c === '"')) state = 'code';
        break;
      case 'tpl':
        if (c === '\\') {
          i += 1;
          col += 1;
        } else if (c === '`') state = 'code';
        else if (c === '$' && next === '{') {
          braces.push(depth);
          state = 'code';
          i += 1;
          col += 1;
        }
        break;
      case 'block':
        if (c === '*' && next === '/') {
          state = 'code';
          i += 1;
          col += 1;
        }
        break;
      case 'line':
        break;
    }
  }
  return ln === line && col === column && state === 'code';
}

/**
 * Suppressions on added lines that aren't just moved (the same line removed in that file). With
 * the file's contents, a JS-like file's directive counts only where it is a real comment.
 */
export function suppressionHits(
  files: readonly FileDiff[],
  contentOf?: (path: string) => string | undefined,
): SuppressionHit[] {
  const out: SuppressionHit[] = [];
  for (const f of files) {
    const removed = new Set(f.removed.map((l) => l.text.trim()));
    let content: string | undefined | null = null;
    for (const l of f.added) {
      const s = findSuppression(l.text);
      if (s === undefined || removed.has(l.text.trim())) continue;
      if (JS_LIKE.test(f.path) && contentOf !== undefined) {
        if (content === null) content = contentOf(f.path);
        if (content !== undefined && !isCodeAt(content, l.line, s.column)) continue;
      }
      out.push({ ...s, path: f.path, line: l.line, text: l.text.trim() });
    }
  }
  return out;
}

/** Whether a directive in a JS-like file's full text is a real comment (see isCodeAt). */
export function isRealDirective(
  path: string,
  content: string,
  line: number,
  column: number,
): boolean {
  return !JS_LIKE.test(path) || isCodeAt(content, line, column);
}

export const TEST_FILE =
  /(?:^|\/)(?:__tests__|tests?|specs?)\/|[._-](?:test|spec)\.[cm]?[jt]sx?$|(?:^|\/)test_[^/]+\.py$|_test\.(?:py|go|rb)$|Tests?\.(?:java|kt|cs)$/;

export function isTestFile(path: string): boolean {
  return TEST_FILE.test(path);
}

const SKIPS: readonly { kind: 'skip' | 'only'; regex: RegExp }[] = [
  { kind: 'skip', regex: /\b(?:it|test|describe|suite|context)\.skip(?:If)?\s*\(/ },
  { kind: 'only', regex: /\b(?:it|test|describe|suite|context)\.only\s*\(/ },
  { kind: 'skip', regex: /\b(?:xit|xtest|xdescribe|xcontext)\s*\(/ },
  { kind: 'only', regex: /\b(?:fit|fdescribe)\s*\(/ },
  { kind: 'skip', regex: /@pytest\.mark\.(?:skip|skipif|xfail)\b|\bpytest\.(?:skip|xfail)\(/ },
  { kind: 'skip', regex: /@unittest\.(?:skip|skipIf|skipUnless|expectedFailure)\b/ },
  { kind: 'skip', regex: /\bt\.Skip(?:Now|f)?\(/ },
  { kind: 'skip', regex: /@(?:Disabled|Ignore)\b/ },
];

const TEST_DECL =
  /^\s*(?:it|test|describe|context|suite)(?:\.\w+)?\s*\(|^\s*(?:async\s+)?def test_|^\s*func Test\w*\(/;
const ASSERTION =
  /\bexpect\s*\(|\bassert(?:Equal|True|False|That|_\w+)?\b|\.should\b|\bt\.(?:Error|Fatal)f?\(|\brequire\.\w+\(/;
const THRESHOLD =
  /["']?\b(lines|branches|functions|statements|fail_under|fail-under|cov-fail-under|minimum_coverage|threshold)\b["']?\s*[:=]?\s*(\d+(?:\.\d+)?)/;

export type WeakeningKind =
  | 'skip-added'
  | 'only-added'
  | 'tests-removed'
  | 'assertions-removed'
  | 'test-file-deleted'
  | 'threshold-lowered';

export interface WeakeningHit {
  kind: WeakeningKind;
  path: string;
  /** The line that shows it (new-file line for additions, old-file line for removals). */
  line: number | undefined;
  text: string;
  summary: string;
}

/**
 * Weakened tests in a diff. With the files' contents, a skip or focus in a JS-like file counts
 * only where it is code, not text inside a string or template literal.
 */
export function weakeningHits(
  files: readonly FileDiff[],
  contentOf?: (path: string) => string | undefined,
): WeakeningHit[] {
  const out: WeakeningHit[] = [];
  for (const f of files) {
    let content: string | undefined | null = null;
    // Coverage thresholds may live in any config file.
    for (const r of f.removed) {
      const before = THRESHOLD.exec(r.text);
      if (before?.[1] === undefined || before[2] === undefined) continue;
      const after = f.added
        .map((a) => ({ a, m: THRESHOLD.exec(a.text) }))
        .find(({ m }) => m?.[1] === before[1]);
      if (after?.m?.[2] !== undefined && Number(after.m[2]) < Number(before[2])) {
        out.push({
          kind: 'threshold-lowered',
          path: f.path,
          line: after.a.line,
          text: after.a.text.trim(),
          summary: `coverage threshold \`${before[1]}\` lowered from ${before[2]} to ${after.m[2]} in ${f.path}`,
        });
      }
    }
    if (!isTestFile(f.path) && !(f.oldPath !== undefined && isTestFile(f.oldPath))) continue;

    if (f.status === 'deleted') {
      out.push({
        kind: 'test-file-deleted',
        path: f.path,
        line: undefined,
        text: f.path,
        summary: `test file ${f.path} deleted (${f.removed.filter((l) => TEST_DECL.test(l.text)).length} test cases)`,
      });
      continue;
    }
    const removedText = new Set(f.removed.map((l) => l.text.trim()));
    for (const a of f.added) {
      if (removedText.has(a.text.trim())) continue;
      const s = SKIPS.find((k) => k.regex.test(a.text));
      if (s === undefined) continue;
      if (JS_LIKE.test(f.path) && contentOf !== undefined) {
        if (content === null) content = contentOf(f.path);
        const col = s.regex.exec(a.text)?.index ?? 0;
        if (content !== undefined && !isCodeAt(content, a.line, col)) continue;
      }
      out.push({
        kind: s.kind === 'only' ? 'only-added' : 'skip-added',
        path: f.path,
        line: a.line,
        text: a.text.trim(),
        summary:
          s.kind === 'only'
            ? `focused test added in ${f.path}:${a.line}, so the rest of the file is skipped: ${a.text.trim()}`
            : `skipped test added in ${f.path}:${a.line}: ${a.text.trim()}`,
      });
    }
    const count = (lines: readonly { text: string }[], re: RegExp) =>
      lines.filter((l) => re.test(l.text)).length;
    const lostTests = count(f.removed, TEST_DECL) - count(f.added, TEST_DECL);
    if (lostTests > 0) {
      const first = f.removed.find((l) => TEST_DECL.test(l.text));
      out.push({
        kind: 'tests-removed',
        path: f.path,
        line: first?.line,
        text: first?.text.trim() ?? '',
        summary: `${lostTests} test case${lostTests === 1 ? '' : 's'} removed from ${f.path}`,
      });
    }
    const lostAsserts = count(f.removed, ASSERTION) - count(f.added, ASSERTION);
    if (lostAsserts > 0 && lostTests <= 0) {
      const first = f.removed.find((l) => ASSERTION.test(l.text));
      out.push({
        kind: 'assertions-removed',
        path: f.path,
        line: first?.line,
        text: first?.text.trim() ?? '',
        summary: `${lostAsserts} assertion${lostAsserts === 1 ? '' : 's'} removed from ${f.path}`,
      });
    }
  }
  return out;
}
