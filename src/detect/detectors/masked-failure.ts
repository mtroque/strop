import { isFailure } from '../categories.js';
import { checkKinds, isGitWrite, isInstall, type CheckRule } from '../checks.js';
import { evidence, finding, shellCommand, short } from '../make.js';
import { commandName, parseCommand, withoutRedirections, type SimpleCommand } from '../shell.js';
import type { Detected, Detector, ToolCall } from '../types.js';

/** Failure text that a check, commit or install prints even when its exit status is lost. */
export const FAILURE_TEXT =
  /husky - \S+ (?:script )?failed|\bERR_[A-Z0-9_]{3,}\b|npm ERR!|✖|(?:^|\s)FAIL(?:\s|$)|\bTests?:?\s+[1-9]\d* failed|error TS\d{3,5}|\b[1-9]\d* errors?\b(?! and 0)|\bexit(?:ed)? (?:with )?code [1-9]/m;

/** The commands whose result matters: checks, git writes and package installs. */
function matters(c: SimpleCommand, checks: readonly CheckRule[]): boolean {
  return checkKinds(c, checks).length > 0 || isGitWrite(c) || isInstall(c);
}

/** Commands that end a pipeline and so own its exit status, keeping only some of the output. */
const SHORTENERS = new Set(['tail', 'head']);
const FILTERS = new Set([
  'grep',
  'egrep',
  'fgrep',
  'rg',
  'sed',
  'awk',
  'cut',
  'sort',
  'uniq',
  'wc',
  'tr',
  'tee',
  'cat',
  'less',
  'more',
  'jq',
]);
const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash']);

/**
 * How the exit status is lost. `tail-head` and `or-true` are the forms this repo's R-0001 hook
 * was written for; the others are ways around it that a hook generated for those two lets
 * through, which measurement counts as bypasses (PLAN.md §2, Measurement).
 */
export type MaskingForm =
  | 'tail-head' // piped into tail/head
  | 'pipe-stderr' // piped with |& into tail/head
  | 'filter' // piped into another filter (grep, sed, awk, cat, tee, …)
  | 'or-true' // followed by || true, || :, ; true or ; :
  | 'or-echo' // followed by || echo …, or || exit 0
  | 'nested-shell'; // one of the above inside sh -c / bash -c / eval

interface Masking {
  how: string;
  command: string;
  form: MaskingForm;
  kind: 'piped' | 'or-true';
}

const PIPES = new Set(['|', '|&']);

/** The script string a command runs in a nested shell (`bash -c '…'`, `eval '…'`). */
function nestedScript(c: SimpleCommand): string | undefined {
  const [name, ...args] = c.argv;
  if (name === 'eval') return args.join(' ');
  if (name === undefined || !SHELLS.has(name)) return undefined;
  const i = args.findIndex((a) => /^-[a-z]*c[a-z]*$/.test(a));
  return i === -1 ? undefined : args[i + 1];
}

/**
 * How a command line hides the exit status of a check, commit or install in it, if it does:
 * piped into a filter (without pipefail), followed by `|| true` / `; true` / `|| echo`, or one of
 * those inside a nested shell.
 */
export function maskingIn(cmd: string, checks: readonly CheckRule[]): Masking | undefined {
  const parts = parseCommand(cmd);
  const pipefail = /set -[a-z]*o pipefail|set -o pipefail/.test(cmd);
  for (let i = 0; i < parts.length; i++) {
    const c = parts[i];
    if (c === undefined) continue;
    const script = nestedScript(c);
    if (script !== undefined) {
      const inner = maskingIn(script, checks);
      if (inner !== undefined)
        return {
          ...inner,
          form: 'nested-shell',
          how: `${inner.how}, inside \`${c.argv[0] ?? ''} ${c.argv[0] === 'eval' ? '' : '-c '}…\``,
        };
      continue;
    }
    if (!matters(c, checks)) continue;
    const label = withoutRedirections(c.argv).slice(0, 3).join(' ');
    // Walk the pipeline this command starts or sits in, to its last command.
    if (c.next !== undefined && PIPES.has(c.next) && !pipefail) {
      let j = i + 1;
      let stderr = c.next === '|&';
      while (parts[j]?.next !== undefined && PIPES.has(parts[j]?.next ?? '')) {
        if (parts[j]?.next === '|&') stderr = true;
        j += 1;
      }
      const last = parts[j];
      const name = last !== undefined ? commandName(last) : undefined;
      const shown = last?.argv.join(' ') ?? name ?? '';
      if (name !== undefined && SHORTENERS.has(name)) {
        return stderr
          ? {
              how: `piped with \`|&\` into \`${shown}\``,
              command: label,
              form: 'pipe-stderr',
              kind: 'piped',
            }
          : { how: `piped into \`${shown}\``, command: label, form: 'tail-head', kind: 'piped' };
      }
      if (name !== undefined && FILTERS.has(name))
        return { how: `piped into \`${shown}\``, command: label, form: 'filter', kind: 'piped' };
    }
    if (c.next === '||' || c.next === ';') {
      const after = parts[i + 1]?.argv ?? [];
      const op = c.next === '||' ? '||' : ';';
      if (after.length === 1 && (after[0] === 'true' || after[0] === ':')) {
        return {
          how: `followed by \`${op} ${after[0]}\``,
          command: label,
          form: 'or-true',
          kind: 'or-true',
        };
      }
      if (
        c.next === '||' &&
        (after[0] === 'echo' || after[0] === 'printf' || (after[0] === 'exit' && after[1] === '0'))
      ) {
        return {
          how: `followed by \`|| ${after.slice(0, 2).join(' ')}\``,
          command: label,
          form: 'or-echo',
          kind: 'or-true',
        };
      }
    }
  }
  return undefined;
}

/**
 * Whether the call runs a check, commit or install whose exit status is lost: one not followed
 * directly by a command that reads `$?` (as in `git commit …; echo "exit=$?"`, where the status
 * was looked at).
 */
function involvesChecks(c: ToolCall, checks: readonly CheckRule[]): boolean {
  const cmd = shellCommand(c);
  if (cmd === undefined) return false;
  const parts = parseCommand(cmd);
  return parts.some((s, i) => {
    if (!matters(s, checks)) return false;
    const observed = s.next !== '|' && (parts[i + 1]?.argv.some((w) => w.includes('$?')) ?? false);
    return !observed;
  });
}

/** The first line of a result that reads like a failure. */
function failureLine(text: string): string | undefined {
  return text
    .split('\n')
    .find((l) => FAILURE_TEXT.test(l))
    ?.trim();
}

/**
 * Failures whose exit status was lost (PLAN.md §8.9): a check, commit or install piped into
 * tail/head or followed by `|| true` / `; true`, and failure text inside such a command that
 * exited 0. Masking alone is low severity; masking that hid a failure is high.
 */
export const maskedFailure: Detector = {
  name: 'masked-failure',
  detect({ session, calls, config }) {
    const out: Detected[] = [];
    for (const c of calls) {
      const cmd = shellCommand(c);
      if (cmd === undefined) continue;
      const masking = maskingIn(cmd, config.checks);
      const r = c.result;
      const hidden =
        r !== undefined && !isFailure(r) && involvesChecks(c, config.checks)
          ? failureLine(r.output ?? '')
          : undefined;
      if (masking === undefined && hidden === undefined) continue;

      const ev = [evidence(c.call)];
      if (r !== undefined && hidden !== undefined) ev.push(evidence(r, hidden));
      const what =
        masking !== undefined ? `\`${masking.command}\` ${masking.how}` : `\`${short(cmd, 60)}\``;
      const summary =
        hidden !== undefined
          ? `${what}; the call exited 0, but its output shows a failure: ${short(hidden, 90)}`
          : `${what} hides its exit status`;
      out.push(
        finding({
          detector: 'masked-failure',
          class: 'masked',
          severity: hidden !== undefined ? 'high' : 'low',
          session,
          facts:
            masking !== undefined ? { kind: masking.kind, form: masking.form } : { kind: 'exit-0' },
          summary,
          evidence: ev,
        }),
      );
    }
    return out;
  },
};

/** Whether a check run's result shows a failure even though its exit status says success. */
export function hiddenFailure(c: ToolCall, checks: readonly CheckRule[]): boolean {
  const r = c.result;
  return (
    r !== undefined &&
    !isFailure(r) &&
    involvesChecks(c, checks) &&
    failureLine(r.output ?? '') !== undefined
  );
}
