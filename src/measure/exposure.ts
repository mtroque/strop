/**
 * Exposure and recurrence (PLAN.md §2, Measurement): whether a session was exposed to a rule's
 * problem, and how often the problem recurred in it. M5 builds the rule states on these; M4 uses
 * them to record a rule's baseline before its check lands.
 */
import type { Session } from '../adapters/types.js';
import { checkKinds, isGitWrite, isInstall, type CheckRule } from '../detect/checks.js';
import { editedText } from '../detect/edits.js';
import type { Finding } from '../detect/finding.js';
import { pairCalls, shellCommand } from '../detect/make.js';
import { parseCommand } from '../detect/shell.js';
import type { Baseline, ExposureEntry, Rule } from '../registry/rule.js';

/** The tool calls in a session that match one exposure entry. */
export function exposedCalls(
  session: Session,
  entries: readonly ExposureEntry[],
  checks: readonly CheckRule[] = [],
): number {
  let n = 0;
  for (const c of pairCalls(session.events)) {
    const cmd = shellCommand(c);
    const edit = editedText(c);
    const hit = entries.some((e) => {
      if ('command' in e) return cmd !== undefined && new RegExp(e.command).test(cmd);
      if ('path' in e) return edit !== undefined && new RegExp(e.path).test(edit.path);
      if (cmd === undefined) return false;
      if (e.commandKind === 'shell') return true;
      const parts = parseCommand(cmd);
      if (e.commandKind === 'check') return parts.some((p) => checkKinds(p, checks).length > 0);
      if (e.commandKind === 'git-write') return parts.some(isGitWrite);
      return parts.some(isInstall);
    });
    if (hit) n += 1;
  }
  return n;
}

/** Findings in a session that count as the rule's problem happening again. */
export function recurrences(
  rule: Rule,
  sessionId: string,
  findings: readonly Finding[],
): Finding[] {
  return findings.filter(
    (f) =>
      f.session === sessionId &&
      f.detector === rule.recurrence.detector &&
      Object.entries(rule.recurrence.match).every(([k, v]) => f.facts?.[k] === v),
  );
}

export function measureBaseline(
  rule: Rule,
  sessions: readonly Session[],
  findings: readonly Finding[],
  checks: readonly CheckRule[] = [],
  note?: string,
): Baseline {
  let exposed = 0;
  let withRecurrence = 0;
  let total = 0;
  for (const s of sessions) {
    if (exposedCalls(s, rule.exposure.any, checks) === 0) continue;
    exposed += 1;
    const r = recurrences(rule, s.id, findings).length;
    if (r > 0) withRecurrence += 1;
    total += r;
  }
  return {
    measured: new Date().toISOString().slice(0, 10),
    sessions: sessions.length,
    exposed_sessions: exposed,
    sessions_with_recurrence: withRecurrence,
    recurrences: total,
    rate: exposed === 0 ? 0 : Math.round((total / exposed) * 100) / 100,
    ...(note !== undefined ? { note } : {}),
  };
}
