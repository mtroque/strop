/**
 * Who changed a rule, and whether a human approved it (PLAN.md §2, Approval flow; M5 review).
 *
 * Every rule-changing command (approve, apply, retire, reinstate, propose --promote/--refresh)
 * records whether it ran from inside an agent session: Claude Code sets CLAUDECODE (and
 * CLAUDE_CODE_SESSION_ID) in the agent's shell. A change that weakens or removes a rule
 * (retiring it, moving it to a softer rung, a hook that blocks less) needs a human approval: an
 * interactive terminal outside any agent session, where the approver types the rule id. `--yes`
 * alone is refused for those. `strop report` also checks transcripts, so an agent that gets past
 * this (a faked terminal, an unset variable) still shows up as a bypass.
 */
import { createInterface } from 'node:readline/promises';
import type { Rule } from './rule.js';

export interface Actor {
  initiated: 'agent' | 'human';
  /** The agent session the command ran in, adapter-qualified ("claude-code:<uuid>"). */
  session?: string;
}

export function actor(env: NodeJS.ProcessEnv = process.env): Actor {
  const inAgent = env['CLAUDECODE'] !== undefined && env['CLAUDECODE'] !== '';
  if (!inAgent) return { initiated: 'human' };
  const id = env['CLAUDE_CODE_SESSION_ID'];
  return {
    initiated: 'agent',
    ...(id !== undefined && id !== '' ? { session: `claude-code:${id}` } : {}),
  };
}

export interface Approval {
  by: string;
  via: 'tty';
  at: string;
}

export interface ApprovalIo {
  env: NodeJS.ProcessEnv;
  isTTY: boolean;
  /** Asks a question on the terminal and returns the answer. */
  ask: (question: string) => Promise<string>;
}

export const terminalIo = (): ApprovalIo => ({
  env: process.env,
  isTTY: process.stdin.isTTY,
  ask: async (q) => {
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    try {
      return await rl.question(q);
    } finally {
      rl.close();
    }
  },
});

/**
 * A human approval for weakening `ruleId`, or the reason there is none. `what` completes
 * "Type R-0001 to …".
 */
export async function humanApproval(
  ruleId: string,
  what: string,
  by: string,
  io: ApprovalIo,
): Promise<Approval | { refused: string }> {
  if (actor(io.env).initiated === 'agent')
    return {
      refused: `this weakens ${ruleId}, and it was run from inside an agent session (CLAUDECODE is set). A human has to ${what}: run the command in your own terminal`,
    };
  if (!io.isTTY)
    return {
      refused: `this weakens ${ruleId}, which needs a human approval in a terminal: --yes is not enough. Run it interactively and type the rule id`,
    };
  const answer = (await io.ask(`This weakens ${ruleId}. Type ${ruleId} to ${what}: `)).trim();
  if (answer !== ruleId) return { refused: `not approved (typed "${answer}", not ${ruleId})` };
  return { by, via: 'tty', at: new Date().toISOString() };
}

type HistoryEntry = Rule['history'][number];

/** A history entry with who ran the command and, for a weakening, the approval. */
export function stamp(
  entry: HistoryEntry,
  weakens: string | undefined,
  approval: Approval | undefined,
): HistoryEntry {
  const a = actor();
  return {
    ...entry,
    initiated: a.initiated,
    ...(a.session !== undefined ? { session: a.session } : {}),
    ...(weakens !== undefined
      ? { weakens: true, note: `${entry.note ?? ''}; weakens it: ${weakens}`.replace(/^; /, '') }
      : {}),
    ...(approval !== undefined ? { approval } : {}),
  };
}
