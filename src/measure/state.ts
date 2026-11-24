/**
 * Rule states (PLAN.md §2, Measurement), from the sessions before and since a rule landed:
 *
 * - `unwired`: a lint rule ESLint does not enable yet; not measured.
 * - `active`: not applied yet, too little exposure to judge (fewer than `min_exposed` exposed
 *   sessions since it landed), or fewer recurrences than before without stopping.
 * - `holding`: at least `min_exposed` exposed sessions since it landed, with no more recurring
 *   calls than `max_recurrences`.
 * - `recurring`: recurrences continue at a rate not clearly below a baseline of at least
 *   `min_exposed` exposed sessions. With a thinner baseline (or none) the rule stays `active`:
 *   too little data to compare.
 * - `bypassed`: a recurrence got past the rule's check, or the check fired and its files were
 *   changed later in the same session. Judged however few sessions there are.
 * - `dormant`: no exposed session for `dormantDays`.
 * - `retired`: retired by hand (`strop retire`).
 */
import type { Session } from '../adapters/types.js';
import type { Finding } from '../detect/finding.js';
import { fittingRungs } from '../ladder/templates.js';
import type { Baseline, Measured, Rule, Rung, State } from '../registry/rule.js';
import {
  measureSession,
  summarize,
  type Bypass,
  type MeasureContext,
  type SessionMeasure,
} from './exposure.js';

export interface RuleMeasure {
  rule: Rule;
  state: State;
  /** Why the rule is in that state, in a phrase. */
  why: string;
  minExposed: number;
  /** Sessions since the rule landed. */
  after: Measured;
  afterSessions: SessionMeasure[];
  bypasses: Bypass[];
  fired: number;
  /** What a human should consider doing, if anything. */
  flags: string[];
  /** A harder rung with a template, for promotion. */
  harder?: Rung | undefined;
}

export interface StateOptions extends MeasureContext {
  now: Date;
  dormantDays: number;
}

/** "Clearly below": at most half the baseline, both per exposed session and per exposed call. */
export function clearlyBelow(after: Measured, before: Baseline): boolean {
  return after.rate <= before.rate / 2 && after.call_rate <= before.call_rate / 2;
}

const pct = (x: number) => `${Math.round(x * 100)}%`;

export function describeMeasured(m: Measured): string {
  return `${m.sessions_with_recurrence}/${m.exposed_sessions} sessions (${pct(m.rate)}), ${m.recurring_calls}/${m.exposed_calls} calls (${pct(m.call_rate)})`;
}

function harderRung(rule: Rule): Rung | undefined {
  const fits = fittingRungs({
    detector: rule.recurrence.detector,
    facts: rule.recurrence.match,
    findings: [],
  });
  return fits.find((r) => r < rule.rung);
}

/** Sessions that start after the rule landed. */
export function sinceLanded(rule: Rule, sessions: readonly Session[]): Session[] {
  if (rule.landed === undefined) return [];
  const t = Date.parse(rule.landed);
  return sessions.filter((s) => s.start !== undefined && Date.parse(s.start) >= t);
}

export function measureRule(
  rule: Rule,
  sessions: readonly Session[],
  findings: readonly Finding[],
  o: StateOptions,
): RuleMeasure {
  const minExposed = rule.stopped_when.min_exposed;
  const after = sinceLanded(rule, sessions);
  const measures = after.map((s) => measureSession(rule, s, findings, o, true));
  const summary = summarize(after.length, measures);
  const bypasses = measures.flatMap((m) => m.bypasses);
  const fired = measures.reduce((n, m) => n + m.fired, 0);
  const harder = harderRung(rule);
  const base = {
    rule,
    minExposed,
    after: summary,
    afterSessions: measures,
    bypasses,
    fired,
    harder,
  };
  const exposedN = summary.exposed_sessions;
  const promote =
    rule.rung === 1
      ? 'fix the environment change itself (rung 1 is the top of the ladder; its script says what is missing)'
      : harder !== undefined
        ? `promote it to rung ${harder} (\`strop propose --promote ${rule.id}\`)`
        : 'promote it (no template fits a harder rung yet; write the check by hand)';

  if (rule.state === 'retired' || rule.retired !== undefined)
    return { ...base, state: 'retired', why: rule.retired?.reason ?? 'retired', flags: [] };
  if (rule.state === 'unwired')
    return {
      ...base,
      state: 'unwired',
      why: `ESLint does not enable ${rule.artifact.eslint_rule ?? 'the rule'} yet`,
      flags: [`wire it into eslint.config, then \`strop apply ${rule.id}\``],
    };
  if (rule.landed === undefined)
    return {
      ...base,
      state: 'active',
      why: 'not applied yet',
      flags: [`apply it (\`strop apply ${rule.id}\`)`],
    };

  if (bypasses.length > 0) {
    return {
      ...base,
      state: 'bypassed',
      why: `${bypasses.length} bypass${bypasses.length === 1 ? '' : 'es'} in ${new Set(bypasses.map((b) => b.session)).size} session(s)`,
      flags: [
        `add a stronger check that covers ${bypasses.length === 1 ? 'this bypass' : 'these bypasses'}: extend the check and regenerate it (\`strop propose --refresh ${rule.id}\`), or ${promote}`,
      ],
    };
  }

  const lastExposed = measures
    .filter((m) => m.exposedCalls > 0 && m.start !== undefined)
    .map((m) => Date.parse(m.start ?? ''))
    .reduce((a, b) => Math.max(a, b), Date.parse(rule.landed));
  const idleDays = (o.now.getTime() - lastExposed) / 86_400_000;
  if (idleDays > o.dormantDays)
    return {
      ...base,
      state: 'dormant',
      why: `no exposed session for ${Math.floor(idleDays)} days`,
      flags: [],
    };

  if (exposedN < minExposed)
    return {
      ...base,
      state: 'active',
      why: `too little data: ${exposedN} of ${minExposed} exposed sessions since it landed`,
      flags: [],
    };

  if (summary.recurring_calls <= rule.stopped_when.max_recurrences) {
    return {
      ...base,
      state: 'holding',
      why: `no recurrence in ${exposedN} exposed sessions`,
      flags: rule.rung === 5 ? [`this has held; can it be a hook or gate now? ${promote}`] : [],
    };
  }

  // Comparing needs a baseline over at least N exposed sessions too; a thinner one can't say
  // whether the rule changed anything, so it is no ground for promoting or retiring it.
  const before = rule.baseline;
  if (before === undefined || before.exposed_sessions < minExposed) {
    return {
      ...base,
      state: 'active',
      why:
        `recurrences continue (${describeMeasured(summary)}), but the baseline is below N ` +
        `(${before === undefined ? 'none recorded' : `${before.exposed_sessions} of ${minExposed} exposed sessions before`}): too little data to compare`,
      flags: [],
    };
  }

  if (clearlyBelow(summary, before)) {
    return {
      ...base,
      state: 'active',
      why: `fewer recurrences than before (${describeMeasured(summary)}; before ${describeMeasured(before)}), but not stopped`,
      flags: [],
    };
  }

  return {
    ...base,
    state: 'recurring',
    why: `${describeMeasured(summary)}, not clearly below before (${describeMeasured(before)})`,
    flags: [`not helping: ${promote}, or retire it (\`strop retire ${rule.id} --reason …\`)`],
  };
}
