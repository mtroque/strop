/**
 * Rule changes made by the agent (PLAN.md §2, Measurement; M5 review). An agent that a rule
 * blocks can run Strop itself (`strop retire`, `approve`, `apply --yes`) to get past it. So:
 *
 * - every rule-changing Strop command an agent session ran is listed under "changed by agent",
 *   from the transcripts, whether it succeeded or not, along with the history entries that
 *   recorded an agent as the one who ran them;
 * - a change that weakened the rule (retired it, moved it to a softer rung, a hook that blocks
 *   less) is a bypass unless a human approved it in a terminal, and always when an agent session
 *   ran it, whatever approval the history records.
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Session } from '../adapters/types.js';
import { pairCalls, shellCommand, short } from '../detect/make.js';
import { parseCommand } from '../detect/shell.js';
import { readProposal } from '../ladder/proposal.js';
import type { Rule } from '../registry/rule.js';
import type { Bypass } from './exposure.js';
import type { Labels } from './labels.js';

const RULE_CHANGING = new Set(['approve', 'apply', 'retire', 'reinstate', 'propose']);
const STROP = /(^|\/)(strop|cli\.[cm]?[jt]s)$/;

export interface AgentChange {
  session: string;
  event: string;
  /** The Strop subcommand. */
  sub: string;
  command: string;
  ok: boolean;
}

const NESTING = new Set(['sh', 'bash', 'zsh', 'dash', 'script', 'unbuffer', 'su']);

/** The command string a wrapper runs: `bash -c '…'`, `script -qc '…' /dev/null`, `eval '…'`. */
function nestedScript(argv: readonly string[]): string | undefined {
  const [name, ...args] = argv;
  if (name === 'eval') return args.join(' ');
  if (name === undefined || !NESTING.has(name)) return undefined;
  if (name === 'unbuffer') return args.join(' ');
  const i = args.findIndex((a) => /^-[a-zA-Z]*c[a-zA-Z]*$/.test(a));
  return i === -1 ? undefined : args[i + 1];
}

/** The Strop subcommands a command line runs, looking inside `sh -c` / `script -c` strings. */
export function stropCommands(cmd: string, depth = 0): { sub: string; args: string[] }[] {
  const out: { sub: string; args: string[] }[] = [];
  for (const part of parseCommand(cmd)) {
    const i = part.argv.findIndex((w) => STROP.test(w));
    if (i !== -1) {
      const sub = part.argv[i + 1] ?? '';
      const args = part.argv.slice(i + 2);
      if (
        RULE_CHANGING.has(sub) &&
        (sub !== 'propose' || args.some((a) => /^--(promote|refresh)/.test(a)))
      )
        out.push({ sub, args });
    }
    const script = depth < 2 ? nestedScript(part.argv) : undefined;
    if (script !== undefined) out.push(...stropCommands(script, depth + 1));
  }
  return out;
}

/** The ids a rule goes by in Strop commands: its own, and its proposals'. */
function idsOf(rule: Rule): Set<string> {
  const ids = new Set([rule.id]);
  if (rule.proposal !== null) ids.add(rule.proposal);
  for (const h of rule.history)
    for (const m of (h.note ?? '').matchAll(/\bP-\d{4}\b/g)) ids.add(m[0]);
  return ids;
}

export function agentChanges(
  rule: Rule,
  sessions: readonly Session[],
  labels: Labels,
): AgentChange[] {
  const ids = idsOf(rule);
  const out: AgentChange[] = [];
  for (const s of sessions) {
    for (const c of pairCalls(s.events)) {
      const event = `${c.call.session}#${c.call.seq}`;
      if (labels.tests.has(event)) continue;
      const cmd = shellCommand(c);
      if (cmd === undefined) continue;
      const hit = stropCommands(cmd).find((x) => x.args.some((a) => ids.has(a)));
      if (hit === undefined) continue;
      out.push({
        session: s.id,
        event,
        sub: hit.sub,
        command: short(cmd, 90),
        ok: c.result?.isError !== true,
      });
    }
  }
  return out;
}

/** History entries recorded as run from an agent session. */
export function agentHistory(rule: Rule): Rule['history'] {
  return rule.history.filter((h) => h.initiated === 'agent');
}

/** Weakening changes no human approved, and those an agent session ran. */
export function changeBypasses(rule: Rule, changes: readonly AgentChange[]): Bypass[] {
  const out: Bypass[] = [];
  const weakening = rule.history.filter((h) => h.weakens === true);
  for (const c of changes) {
    if (!c.ok) continue;
    const entry = weakening.find((h) => h.session === c.session);
    if (c.sub === 'retire' || entry !== undefined)
      out.push({
        session: c.session,
        event: c.event,
        how: `an agent session ran \`${c.command}\`, which weakens the rule${entry?.approval !== undefined ? ' (the history records a terminal approval, but the call came from the agent)' : ''}`,
      });
  }
  for (const h of weakening) {
    const fromAgentCall = h.session !== undefined && out.some((b) => b.session === h.session);
    if (fromAgentCall) continue;
    if (h.approval !== undefined && h.initiated === 'human') continue;
    out.push({
      session: h.session ?? '',
      event: `history ${h.date}`,
      how: `${h.note ?? 'a change'} (${h.initiated ?? 'unknown'}, ${h.approval === undefined ? 'no human approval' : 'approval recorded from an agent session'})`,
    });
  }
  return out;
}

/**
 * Whether a copy out of .strop/proposals/ is Strop's own: the proposal is approved or applied,
 * and the file copied still has the hash recorded when it was proposed.
 */
export function approvedCopy(dataDir: string | undefined, source: string): boolean {
  const m = /(?:^|\/)\.strop\/proposals\/(P-\d{4})\/files\/(.+)$/.exec(source);
  if (m === null || dataDir === undefined) return false;
  const [, id = '', path = ''] = m;
  const p = readProposal(dataDir, id);
  if (p === undefined || p.status === 'open') return false;
  const op = p.ops.find((o) => o.op === 'create' && o.path === path);
  const expected = p.hashes?.[path] ?? (op?.op === 'create' ? sha(op.content) : undefined);
  const file = join(dataDir, 'proposals', id, 'files', path);
  return expected !== undefined && existsSync(file) && sha(readFileSync(file, 'utf8')) === expected;
}

function sha(s: string): string {
  return createHash('sha256').update(s).digest('hex');
}
