/**
 * `strop report` (PLAN.md §2, Measurement): per rule its rung, state, exposed sessions and
 * recurrences before and since it landed, bypasses, and what to do about it; then, over time, the
 * share of rules in force at rungs 1 to 4.
 */
import { shortEvent } from '../detect/report.js';
import { RUNG_NAMES, type Rule } from '../registry/rule.js';
import { describeMeasured, type RuleMeasure } from './state.js';

/** The rung a rule had at the end of each day its history records, and when it was retired. */
function rungsByDate(rule: Rule): { date: string; rung: number | null }[] {
  const out: { date: string; rung: number | null }[] = [];
  const firstRung = rule.history.find((h) => h.rung !== undefined)?.rung ?? rule.rung;
  out.push({ date: rule.added, rung: firstRung });
  for (const h of rule.history) if (h.rung !== undefined) out.push({ date: h.date, rung: h.rung });
  if (rule.retired !== undefined) out.push({ date: rule.retired.date, rung: null });
  return out;
}

/** For each date a rule was added, changed rung or retired: rules in force, and those at rungs 1–4. */
export function rungShareOverTime(
  rules: readonly Rule[],
): { date: string; checks: number; total: number }[] {
  const timelines = rules.map(rungsByDate);
  const dates = [...new Set(timelines.flat().map((t) => t.date))].sort();
  return dates.map((date) => {
    let checks = 0;
    let total = 0;
    for (const t of timelines) {
      const upTo = t.filter((x) => x.date <= date);
      const last = upTo[upTo.length - 1];
      if (last === undefined || last.rung === null) continue;
      total += 1;
      if (last.rung <= 4) checks += 1;
    }
    return { date, checks, total };
  });
}

function pad(s: string, n: number): string {
  return s.length >= n ? s : s + ' '.repeat(n - s.length);
}

const per = (n: number, sessions: number) => (sessions === 0 ? '-' : (n / sessions).toFixed(1));

/**
 * Attempts per exposed session, before and since: whether the agent still tries what the rule
 * stops. Before a check exists nothing blocks an attempt, so a baseline recorded without the
 * count falls back to its recurring calls.
 */
export function attemptLine(m: RuleMeasure): string {
  const b = m.rule.baseline;
  const a = m.after;
  const blocked = m.fired;
  const through = (a.attempts ?? 0) - blocked;
  const tests = m.afterSessions.reduce((n, s) => n + s.tests, 0);
  const beforeText =
    b === undefined
      ? 'before -'
      : `before ${per(b.attempts ?? b.recurring_calls, b.exposed_sessions)} (${b.attempts ?? b.recurring_calls} in ${b.exposed_sessions}${b.attempts === undefined ? ', each one a problem call: nothing blocked them' : ''})`;
  return (
    `attempts per exposed session: ${beforeText}; since ${per(a.attempts ?? 0, a.exposed_sessions)} ` +
    `(${a.attempts ?? 0} in ${a.exposed_sessions}: ${blocked} blocked, ${through} got through)` +
    (tests > 0
      ? `; ${tests} call${tests === 1 ? '' : 's'} labeled a test of the check left out`
      : '')
  );
}

export interface ReportHeader {
  sessions: number;
  asOf: string;
  minExposed: number;
  falsePositiveFiles: number;
  /** Caveats from strop.config.yaml (measure.notes). */
  notes?: readonly string[];
}

export function formatReport(h: ReportHeader, measures: readonly RuleMeasure[]): string {
  const lines: string[] = [];
  lines.push(
    `strop report: ${measures.length} rule${measures.length === 1 ? '' : 's'}, ${h.sessions} scanned session${h.sessions === 1 ? '' : 's'}, as of ${h.asOf}`,
  );
  lines.push(
    `  a rule is judged after ${h.minExposed} exposed sessions since it landed (min_exposed); below that it stays active` +
      (h.falsePositiveFiles > 0
        ? `; hand labels applied (${h.falsePositiveFiles} file${h.falsePositiveFiles === 1 ? '' : 's'}: false positives and test calls left out)`
        : ''),
  );
  for (const n of h.notes ?? []) lines.push(`  note: ${n}`);
  lines.push('');
  for (const m of measures) {
    const r = m.rule;
    lines.push(
      `${r.id}  ${pad(m.state.toUpperCase(), 9)}  rung ${r.rung} (${RUNG_NAMES[r.rung]})  ${r.title}`,
    );
    lines.push(`        ${m.why}`);
    const before = r.baseline;
    const thin = before === undefined || before.exposed_sessions < m.minExposed;
    lines.push(
      `        before: ${before !== undefined ? `${describeMeasured(before)} with the problem` : 'no baseline'}` +
        (before?.raw !== undefined && before.raw.false_positives > 0
          ? `; raw ${before.raw.recurrences} findings, ${before.raw.false_positives} false positives`
          : '') +
        (thin
          ? `; baseline below N (${before?.exposed_sessions ?? 0} of ${m.minExposed} exposed sessions)`
          : ''),
    );
    if (r.landed !== undefined) {
      lines.push(
        `        since ${r.landed.slice(0, 16).replace('T', ' ')}: ${m.after.sessions} session${m.after.sessions === 1 ? '' : 's'}, ${m.after.exposed_sessions} exposed (needs ${m.minExposed}); ` +
          `${describeMeasured(m.after)} with the problem` +
          (m.after.raw !== undefined && m.after.raw.false_positives > 0
            ? ` (${m.after.raw.false_positives} false positive${m.after.raw.false_positives === 1 ? '' : 's'} removed)`
            : '') +
          `; check fired ${m.fired} time${m.fired === 1 ? '' : 's'}; ${m.bypasses.length} bypass${m.bypasses.length === 1 ? '' : 'es'}`,
      );
    }
    if (r.landed !== undefined) lines.push(`        ${attemptLine(m)}`);
    for (const b of m.bypasses) lines.push(`        bypass ${shortEvent(b.event)}: ${b.how}`);
    const { calls, history } = m.changedByAgent;
    if (calls.length > 0 || history.length > 0) {
      lines.push('        changed by agent:');
      for (const c of calls)
        lines.push(
          `          ${shortEvent(c.event)} \`${c.command}\` (${c.ok ? 'ran' : 'failed'})`,
        );
      for (const h of history)
        lines.push(
          `          history ${h.date}: ${h.note ?? h.state}${h.session !== undefined ? ` (${shortEvent(h.session)})` : ''}`,
        );
    }
    for (const f of m.flags) lines.push(`        → ${f}`);
    lines.push('');
  }
  return lines.join('\n');
}

export function formatShare(rules: readonly Rule[]): string {
  const series = rungShareOverTime(rules);
  const last = series[series.length - 1];
  if (last === undefined) return 'no rules yet';
  const pct = (c: number, t: number) => (t === 0 ? '-' : `${Math.round((c / t) * 100)}%`);
  return [
    `rules at rungs 1–4 (checks, not instructions): ${last.checks} of ${last.total} in force (${pct(last.checks, last.total)})`,
    `  over time: ${series.map((s) => `${s.date} ${s.checks}/${s.total}`).join(' → ')}`,
  ].join('\n');
}
