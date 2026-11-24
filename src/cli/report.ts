/**
 * Measurement commands (PLAN.md §2, Measurement; §7, M5): `report` judges every rule against the
 * sessions since it landed and records the state in the registry; `retire` retires a rule, with
 * approval.
 */
import { join, resolve } from 'node:path';
import type { Command } from 'commander';
import { InvalidArgumentError } from 'commander';
import { loadConfig } from '../config.js';
import { readLatestFindings } from '../detect/store.js';
import { readLabels } from '../measure/labels.js';
import { formatReport, formatShare } from '../measure/report.js';
import { measureRule, type RuleMeasure } from '../measure/state.js';
import {
  Rule as RuleSchema,
  readRule,
  readRules,
  today,
  writeRule,
  type Rule,
} from '../registry/rule.js';
import { humanApproval, stamp, terminalIo } from '../registry/approval.js';
import { loadSessions } from './findings.js';

interface Common {
  project: string;
  dataDir?: string;
}

function paths(flags: Common): { project: string; dataDir: string } {
  const project = resolve(flags.project);
  return { project, dataDir: resolve(flags.dataDir ?? join(project, '.strop')) };
}

function isoTime(v: string): Date {
  const t = Date.parse(v);
  if (Number.isNaN(t))
    throw new InvalidArgumentError('must be an ISO time, e.g. 2026-11-23T14:05:00Z');
  return new Date(t);
}

/** The project's check patterns and measurement settings. */
export function measureContext(project: string, dataDir?: string) {
  const config = loadConfig(project);
  return {
    checks: config.detect.checks.map((c) => ({
      kind: c.kind,
      regex: new RegExp(c.regex, (c.flags ?? '').replace('g', '')),
    })),
    labels: readLabels(project, config.measure.labels),
    labelFiles: config.measure.labels.length,
    dormantDays: config.measure.dormantDays,
    notes: config.measure.notes,
    project,
    dataDir,
  };
}

/** The rule as `report` leaves it: its state, the measurement behind it, and history. */
export function recorded(m: RuleMeasure, date: string): Rule {
  const r = m.rule;
  const next: Rule = { ...r, state: m.state };
  if (r.landed !== undefined && m.state !== 'unwired' && m.state !== 'retired') {
    next.since_landed = {
      measured: date,
      ...m.after,
      bypasses: m.bypasses.length,
      fired: m.fired,
    };
  }
  if (m.state !== r.state) next.history = [...r.history, { date, state: m.state, note: m.why }];
  if (m.state === 'holding' && r.rung === 5 && m.harder !== undefined) {
    const attempts = r.promotion_attempts ?? [];
    if (!attempts.some((a) => a.date === date && a.outcome.startsWith('suggested')))
      next.promotion_attempts = [
        ...attempts,
        {
          date,
          to_rung: m.harder,
          outcome: `suggested by strop report: held over ${m.after.exposed_sessions} exposed sessions`,
        },
      ];
  }
  return next;
}

export function registerReport(program: Command): void {
  program
    .command('report')
    .description(
      'judge each rule against the sessions since it landed: holding, recurring, bypassed, …',
    )
    .option('--as-of <time>', 'measure as of this time instead of now (ISO time)', isoTime)
    .option('--no-write', 'print only; do not record states in .strop/rules')
    .option('--project <dir>', 'the project', '.')
    .option('--data-dir <dir>', 'where Strop keeps its data (default: <project>/.strop)')
    .action((flags: Common & { asOf?: Date; write: boolean }, cmd: Command) => {
      const { project, dataDir } = paths(flags);
      const rules = readRules(dataDir);
      if (rules.length === 0) {
        console.log('no rules; propose one with `strop propose`');
        return;
      }
      const now = flags.asOf ?? new Date();
      const sessions = loadSessions(dataDir).filter(
        (s) => s.start === undefined || Date.parse(s.start) <= now.getTime(),
      );
      if (sessions.length === 0) cmd.error('error: no scanned sessions; run `strop scan` first');
      const latest = readLatestFindings(dataDir);
      if (latest === undefined) cmd.error('error: no findings; run `strop findings` first');
      const ctx = (() => {
        try {
          return measureContext(project, dataDir);
        } catch (e) {
          return cmd.error(`error: ${e instanceof Error ? e.message : String(e)}`);
        }
      })();
      const measures = rules.map((r) =>
        measureRule(r, sessions, latest.findings, { ...ctx, now, dormantDays: ctx.dormantDays }),
      );
      const date = now.toISOString().slice(0, 10);
      const minExposed = Math.min(...rules.map((r) => r.stopped_when.min_exposed));
      console.log(
        formatReport(
          {
            sessions: sessions.length,
            asOf: now.toISOString().slice(0, 16).replace('T', ' '),
            minExposed,
            falsePositiveFiles: ctx.labelFiles,
            notes: ctx.notes,
          },
          measures,
        ),
      );
      const after = measures.map((m) => recorded(m, date));
      console.log(formatShare(after));
      if (flags.write) {
        // Compared in schema order, so key order alone is not a change.
        const same = (a: Rule, b: Rule | undefined) =>
          b !== undefined &&
          JSON.stringify(RuleSchema.parse(a)) === JSON.stringify(RuleSchema.parse(b));
        const changed = after.filter((r, i) => !same(r, measures[i]?.rule));
        for (const r of changed) writeRule(dataDir, r);
        console.log(
          `\nrecorded ${changed.length} rule${changed.length === 1 ? '' : 's'} in ${join(dataDir, 'rules')}`,
        );
      }
    });

  program
    .command('retire')
    .description(
      'retire a rule that is not helping (a human types the rule id in a terminal; its files stay)',
    )
    .argument('<rule>', 'rule id')
    .requiredOption('--reason <text>', 'why it is retired')
    .option('--by <name>', 'who approved it', 'owner')
    .option(
      '--yes',
      'not enough on its own: retiring weakens the rule, so it needs a typed approval',
    )
    .option('--project <dir>', 'the project', '.')
    .option('--data-dir <dir>', 'where Strop keeps its data (default: <project>/.strop)')
    .action(async (id: string, flags: Common & { reason: string; by: string }, cmd: Command) => {
      const { dataDir } = paths(flags);
      const rule = readRule(dataDir, id);
      if (rule === undefined) cmd.error(`error: no rule ${id} in ${dataDir}`);
      if (rule.state === 'retired') cmd.error(`error: ${id} is already retired`);
      const approval = await humanApproval(id, 'retire it', flags.by, terminalIo());
      if ('refused' in approval) cmd.error(`error: ${approval.refused}`);
      const date = today();
      writeRule(dataDir, {
        ...rule,
        state: 'retired',
        retired: { date, by: flags.by, reason: flags.reason },
        history: [
          ...rule.history,
          stamp({ date, state: 'retired', note: flags.reason }, 'retired', approval),
        ],
      });
      console.log(
        `${id} retired. Its files are still in the project (${[rule.artifact.path, ...(rule.artifact.files ?? [])].filter((v, i, a) => a.indexOf(v) === i).join(', ')}); remove them by hand if they should go.`,
      );
    });

  program
    .command('reinstate')
    .description('undo a retirement: the rule is active again and measured as before')
    .argument('<rule>', 'rule id')
    .requiredOption('--reason <text>', 'why it is back')
    .option('--project <dir>', 'the project', '.')
    .option('--data-dir <dir>', 'where Strop keeps its data (default: <project>/.strop)')
    .action((id: string, flags: Common & { reason: string }, cmd: Command) => {
      const { dataDir } = paths(flags);
      const rule = readRule(dataDir, id);
      if (rule === undefined) cmd.error(`error: no rule ${id} in ${dataDir}`);
      if (rule.state !== 'retired' && rule.retired === undefined)
        cmd.error(`error: ${id} is not retired`);
      const next: Rule = {
        ...rule,
        state: 'active',
        history: [
          ...rule.history,
          stamp(
            { date: today(), state: 'active', note: `reinstated: ${flags.reason}` },
            undefined,
            undefined,
          ),
        ],
      };
      delete next.retired;
      writeRule(dataDir, next);
      console.log(`${id} reinstated: active, measured from when it landed`);
    });
}
