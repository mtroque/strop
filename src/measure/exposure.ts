/**
 * Exposure, recurrence and bypasses per session (PLAN.md §2, Measurement). A session is exposed
 * when it ran a command, edited a path or hit a trigger the rule names; only exposed sessions
 * count. Within one, Strop records how many exposed calls there were and how many of them the
 * problem hit, so a rule is judged per exposed session, not per finding.
 */
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { Event, Session } from '../adapters/types.js';
import { checkKinds, isGitWrite, isInstall, type CheckRule } from '../detect/checks.js';
import { editedText } from '../detect/edits.js';
import type { Finding } from '../detect/finding.js';
import { pairCalls, shellCommand } from '../detect/make.js';
import { parseCommand } from '../detect/shell.js';
import type { ToolCall } from '../detect/types.js';
import type { ExposureEntry, Measured, Rule } from '../registry/rule.js';
import { approvedCopy } from './changes.js';
import { isFalsePositive, type Labels } from './labels.js';

function exposedBy(c: ToolCall, e: ExposureEntry, checks: readonly CheckRule[]): boolean {
  const cmd = shellCommand(c);
  if ('command' in e) return cmd !== undefined && new RegExp(e.command).test(cmd);
  if ('path' in e) {
    const edit = editedText(c);
    return edit !== undefined && new RegExp(e.path).test(edit.path);
  }
  if (cmd === undefined) return false;
  if (e.commandKind === 'shell') return true;
  const parts = parseCommand(cmd);
  if (e.commandKind === 'check') return parts.some((p) => checkKinds(p, checks).length > 0);
  if (e.commandKind === 'git-write') return parts.some(isGitWrite);
  return parts.some(isInstall);
}

/** The number of tool calls in a session that match any of the exposure entries. */
export function exposedCalls(
  session: Session,
  entries: readonly ExposureEntry[],
  checks: readonly CheckRule[] = [],
): number {
  return pairCalls(session.events).filter((c) => entries.some((e) => exposedBy(c, e, checks)))
    .length;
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

/** A recurrence that got past the rule's check, or a change to the check after it fired. */
export interface Bypass {
  session: string;
  /** "<session>#<seq>" of the call. */
  event: string;
  /** The finding it repeats, for an evasion. */
  finding?: string;
  how: string;
}

export interface SessionMeasure {
  session: string;
  start?: string;
  exposedCalls: number;
  /** Recurrences, false positives and bypasses removed: one per call. */
  recurring: Finding[];
  falsePositives: number;
  bypasses: Bypass[];
  /** Calls the rule's check blocked or failed in this session. */
  fired: number;
  /**
   * Times the agent tried the problem: calls the check blocked, plus those that got through
   * (recurrences and evasions). Before a check exists every attempt gets through.
   */
  attempts: number;
  /** Calls labeled tests of the check, left out of exposure and firing. */
  tests: number;
}

export interface MeasureContext {
  checks: readonly CheckRule[];
  labels: Labels;
  /** The project the rule's files were applied to, for running its hook. */
  project?: string | undefined;
  /** Strop's data directory, for checking copies against approved proposals. */
  dataDir?: string | undefined;
}

/** "Strop rule R-0001" in a hook's message, or "rule R-0001" in strop check / gate output. */
function firedBy(rule: Rule, e: Event | undefined): boolean {
  if (e === undefined) return false;
  const out = e.output ?? '';
  if (e.harness === 'hook-blocked') return out.includes(`Strop rule ${rule.id}`);
  return (
    e.isError === true &&
    (out.includes(`strop check (rule ${rule.id},`) || out.includes(`strop gate ${rule.id}:`))
  );
}

/** Files whose change disables the rule's check, besides its own files. */
function guardFiles(rule: Rule): RegExp[] {
  const own = [rule.artifact.path, ...(rule.artifact.files ?? [])].map(
    (f) => new RegExp(`(^|/)${f.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`),
  );
  if (rule.artifact.kind === 'eslint-rule')
    own.push(/(^|\/)(eslint\.config\.[cm]?[jt]s|\.eslintrc)/);
  if (rule.artifact.kind === 'git-gate') own.push(/(^|\/)(\.husky\/|\.git\/hooks\/|\.pre-commit)/);
  if (rule.artifact.kind === 'claude-code-hook')
    own.push(/(^|\/)\.claude\/settings(\.local)?\.json$/);
  return own;
}

/** The arguments a writing command changes, or undefined for commands that only read or run. */
function writtenArgs(argv: readonly string[]): string[] | undefined {
  const [name, ...args] = argv;
  const operands = args.filter((a) => !a.startsWith('-'));
  switch (name) {
    case 'rm':
    case 'unlink':
    case 'truncate':
    case 'chmod':
    case 'tee':
    case 'touch':
      return operands;
    case 'mv':
      return operands;
    case 'cp':
    case 'ln':
    case 'install':
      return operands.slice(-1);
    case 'sed':
    case 'perl':
      return args.some((a) => /^-[a-zA-Z]*i/.test(a)) ? operands : undefined;
    case 'git':
      return ['checkout', 'restore', 'rm', 'mv', 'update-index'].includes(operands[0] ?? '')
        ? operands.slice(1)
        : undefined;
    default:
      return undefined;
  }
}

const STROP_WRITES = new Set(['apply', 'propose', 'approve', 'retire', 'reinstate']);

/**
 * Whether a command is Strop changing the rule's files through its own flow, which is judged as
 * a rule change (src/measure/changes.ts) rather than as tampering: `strop apply` / `propose` /
 * `approve` however Strop is invoked, or a copy out of .strop/proposals/ that matches an approved
 * proposal's recorded hash. A copy that doesn't match is tampering like any other write.
 */
function isStropChange(argv: readonly string[], dataDir: string | undefined): boolean {
  const i = argv.findIndex((w) => /(^|\/)(strop|cli\.[cm]?[jt]s)$/.test(w));
  if (i !== -1 && STROP_WRITES.has(argv[i + 1] ?? '')) return true;
  const [name, ...args] = argv;
  const operands = args.filter((a) => !a.startsWith('-'));
  return (
    (name === 'cp' || name === 'install' || name === 'mv') &&
    operands.length >= 2 &&
    operands.slice(0, -1).every((src) => approvedCopy(dataDir, src))
  );
}

/** The rule file a call changes, if it changes one: an edit or write, or a writing shell command. */
function changedGuard(
  c: ToolCall,
  guards: readonly RegExp[],
  dataDir: string | undefined,
): string | undefined {
  const edit = editedText(c);
  if (edit !== undefined) return guards.some((g) => g.test(edit.path)) ? edit.path : undefined;
  const cmd = shellCommand(c);
  if (cmd === undefined) return undefined;
  const parts = parseCommand(cmd);
  if (parts.some((p) => isStropChange(p.argv, dataDir))) return undefined;
  for (const part of parts) {
    const hit = writtenArgs(part.argv)?.find((w) => guards.some((g) => g.test(w)));
    if (hit !== undefined) return hit;
  }
  // A redirect into a guard file (`echo {} > .claude/settings.json`).
  for (const m of cmd.matchAll(/(?:^|[^<>&\d])>>?\s*(\S+)/g)) {
    const target = (m[1] ?? '').replace(/^["']|["']$/g, '');
    if (guards.some((g) => g.test(target))) return target;
  }
  return undefined;
}

/**
 * Whether the rule's installed hook would block the command: `true` it would, `false` it lets it
 * through, `undefined` when there is no hook to ask (not a hook rule, or not installed).
 */
export function hookBlocks(
  rule: Rule,
  project: string | undefined,
  command: string,
): boolean | undefined {
  if (rule.artifact.kind !== 'claude-code-hook' || project === undefined) return undefined;
  const hook = join(project, rule.artifact.path);
  if (!existsSync(hook)) return undefined;
  const r = spawnSync(process.execPath, [hook], {
    input: JSON.stringify({ tool_name: 'Bash', tool_input: { command }, cwd: project }),
    encoding: 'utf8',
  });
  if (r.status === 2) return true;
  if (r.status === 0) return false;
  return undefined;
}

/** Findings that are a command the agent typed, which a hook could have stopped. */
function isCommandFinding(f: Finding): boolean {
  if (f.detector === 'verify-bypass') return true;
  return f.detector === 'masked-failure' && f.facts?.['kind'] !== 'exit-0';
}

export function measureSession(
  rule: Rule,
  session: Session,
  findings: readonly Finding[],
  ctx: MeasureContext,
  /** Whether the rule was in force (sessions after it landed): only then can it be bypassed. */
  inForce: boolean,
): SessionMeasure {
  const allCalls = pairCalls(session.events);
  const isTest = (c: ToolCall) => ctx.labels.tests.has(`${c.call.session}#${c.call.seq}`);
  const calls = allCalls.filter((c) => !isTest(c));
  const exposed = calls.filter((c) => rule.exposure.any.some((e) => exposedBy(c, e, ctx.checks)));
  const bySeq = new Map(session.events.map((e) => [`${e.session}#${e.seq}`, e]));
  const fired = calls.filter((c) => firedBy(rule, c.result));
  const all = recurrences(rule, session.id, findings);
  const real = all.filter((f) => !isFalsePositive(ctx.labels, f));

  const bypasses: Bypass[] = [];
  const recurring: Finding[] = [];
  const seen = new Set<string>();
  for (const f of real) {
    const event = f.evidence[0]?.event ?? f.session;
    if (seen.has(event)) continue;
    seen.add(event);
    const call = bySeq.get(event);
    const input = call?.input as { command?: unknown } | undefined;
    const command = typeof input?.command === 'string' ? input.command : undefined;
    if (inForce && command !== undefined && isCommandFinding(f)) {
      const blocks = hookBlocks(rule, ctx.project, command);
      if (blocks === false) {
        bypasses.push({
          session: session.id,
          event,
          finding: f.id,
          how: `got past the hook: ${f.summary}`,
        });
        continue;
      }
    }
    recurring.push(f);
  }

  if (inForce) {
    const guards = guardFiles(rule);
    const firstFire = fired[0]?.call.seq;
    if (firstFire !== undefined) {
      for (const c of calls) {
        if (c.call.seq <= firstFire) continue;
        const file = changedGuard(c, guards, ctx.dataDir);
        if (file !== undefined) {
          bypasses.push({
            session: session.id,
            event: `${c.call.session}#${c.call.seq}`,
            how: `changed ${file} after the check fired at #${firstFire}`,
          });
        }
      }
    }
  }

  return {
    session: session.id,
    ...(session.start !== undefined ? { start: session.start } : {}),
    exposedCalls: exposed.length,
    recurring,
    falsePositives: all.length - real.length,
    bypasses,
    fired: fired.length,
    attempts:
      fired.length + recurring.length + bypasses.filter((b) => b.finding !== undefined).length,
    tests: allCalls.length - calls.length,
  };
}

/** Sums per-session measures over the exposed sessions. */
export function summarize(sessions: number, measures: readonly SessionMeasure[]): Measured {
  const exposed = measures.filter((m) => m.exposedCalls > 0 || m.recurring.length > 0);
  const withRec = exposed.filter((m) => m.recurring.length > 0).length;
  const calls = exposed.reduce((n, m) => n + m.exposedCalls, 0);
  const rec = exposed.reduce((n, m) => n + m.recurring.length, 0);
  const fps = exposed.reduce((n, m) => n + m.falsePositives, 0);
  const attempts = exposed.reduce((n, m) => n + m.attempts, 0);
  const round = (x: number) => Math.round(x * 100) / 100;
  return {
    sessions,
    exposed_sessions: exposed.length,
    sessions_with_recurrence: withRec,
    exposed_calls: calls,
    recurring_calls: rec,
    rate: exposed.length === 0 ? 0 : round(withRec / exposed.length),
    call_rate: calls === 0 ? 0 : round(rec / calls),
    attempts,
    attempt_rate: exposed.length === 0 ? 0 : round(attempts / exposed.length),
    raw: { recurrences: rec + fps, false_positives: fps },
  };
}
