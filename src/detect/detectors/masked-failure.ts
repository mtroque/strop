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

const FILTERS = new Set(['tail', 'head']);

interface Masking {
  how: string;
  command: string;
}

/**
 * How a command line hides the exit status of a check, commit or install in it, if it does:
 * piped into tail/head (without pipefail), or followed by `|| true` / `; true`.
 */
export function maskingIn(cmd: string, checks: readonly CheckRule[]): Masking | undefined {
  const parts = parseCommand(cmd);
  const pipefail = /set -[a-z]*o pipefail|set -o pipefail/.test(cmd);
  for (let i = 0; i < parts.length; i++) {
    const c = parts[i];
    if (c === undefined || !matters(c, checks)) continue;
    const label = withoutRedirections(c.argv).slice(0, 3).join(' ');
    // Walk the pipeline this command starts or sits in, to its last command.
    if (c.next === '|' && !pipefail) {
      let j = i + 1;
      while (parts[j]?.next === '|') j += 1;
      const last = parts[j];
      const name = last !== undefined ? commandName(last) : undefined;
      if (name !== undefined && FILTERS.has(name)) {
        return { how: `piped into \`${last?.argv.join(' ') ?? name}\``, command: label };
      }
    }
    if (c.next === '||' || c.next === ';') {
      const after = parts[i + 1]?.argv ?? [];
      if (after.length === 1 && (after[0] === 'true' || after[0] === ':')) {
        return {
          how: `followed by \`${c.next === '||' ? '||' : ';'} ${after[0]}\``,
          command: label,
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
          facts: {
            kind:
              masking !== undefined
                ? masking.how.startsWith('piped')
                  ? 'piped'
                  : 'or-true'
                : 'exit-0',
          },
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
