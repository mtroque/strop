/**
 * A rule's baseline (PLAN.md §2, Approval flow): its recurrence per exposed session before its
 * check landed, recorded by `strop baseline` for `strop report` to compare against.
 */
import type { Session } from '../adapters/types.js';
import type { Finding } from '../detect/finding.js';
import type { Baseline, Rule } from '../registry/rule.js';
import { measureSession, summarize, type MeasureContext } from './exposure.js';

/** Sessions that start before the rule landed (all of them if it has not landed). */
export function beforeLanded(rule: Rule, sessions: readonly Session[]): Session[] {
  if (rule.landed === undefined) return [...sessions];
  const t = Date.parse(rule.landed);
  return sessions.filter((s) => s.start === undefined || Date.parse(s.start) < t);
}

export function measureBaseline(
  rule: Rule,
  sessions: readonly Session[],
  findings: readonly Finding[],
  ctx: MeasureContext,
  note?: string,
): Baseline {
  const before = beforeLanded(rule, sessions);
  const measures = before.map((s) => measureSession(rule, s, findings, ctx, false));
  return {
    measured: new Date().toISOString().slice(0, 10),
    ...summarize(before.length, measures),
    ...(note !== undefined ? { note } : {}),
  };
}
