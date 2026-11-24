/**
 * Claude Code's own messages in tool results and user turns (PLAN.md §2, harness-block). These
 * are fixed strings from the harness (taken from Claude Code HARNESS_VERSION), so matching them is precise
 * as long as they are matched where the harness puts them:
 *
 * - a refusal, denial, block or rejection is the tool result itself: an error result that starts
 *   with the message (so the same words inside ordinary output, like a grep hit, don't count);
 * - truncation markers are whole lines inside otherwise normal output;
 * - an interrupt is a user message of its own.
 */

/** The Claude Code version these strings were taken from. The coverage report warns on others. */
export const HARNESS_VERSION = '2.1.330';

export type HarnessKind =
  | 'refused-unverifiable'
  | 'permission-denied'
  | 'classifier-blocked'
  | 'user-rejected'
  | 'interrupted'
  | 'truncated'
  | 'hook-blocked';

/** Messages that replace a tool's result. Tried in order, against the start of an error result. */
const BLOCKS: readonly { kind: HarnessKind; regex: RegExp }[] = [
  {
    kind: 'refused-unverifiable',
    regex: /too complex to verify that it stays inside the worktree/,
  },
  {
    kind: 'user-rejected',
    regex:
      /^The user doesn't want to proceed with this tool use\.|^Permission for this tool use was denied\. The tool use was rejected/,
  },
  {
    kind: 'classifier-blocked',
    regex:
      /denied by the Claude Code auto mode classifier|Auto mode classifier blocked|Auto mode's classifier blocked|[Bb]locked by (?:the session's )?auto[- ]mode|Blocked by (?:fast |safety )?classifier|blocked by safety classifier/,
  },
  {
    kind: 'permission-denied',
    regex:
      /^Permission for this (?:action|command|tool use) (?:has been|was) denied|Permission to use \S+.*? has been denied|has been denied by permission rule|denied by your permission settings|has been denied because Claude Code is running in don't ask mode/,
  },
];

/**
 * A PreToolUse hook that blocked the call (exit 2): the result is the hook's message, and the
 * command never ran. Not a harness problem; measurement counts it as the rule's check firing.
 */
const HOOK_BLOCKED = /^PreToolUse:\S+ hook error: /;

/** How far into an error result a block message may start. */
const BLOCK_HEAD = 300;

const TRUNCATED =
  /^\.\.\. \[\d+ (?:lines|characters) truncated\] \.\.\.$|^Output too large \([^)\n]+\)\. Full output saved to: /m;

const INTERRUPTED = /^\[Request interrupted(?: by user)?[^\]]*\]/;

/** The harness condition a tool result reports, if any. */
export function harnessKindOfResult(text: string, isError: boolean): HarnessKind | undefined {
  if (isError) {
    if (HOOK_BLOCKED.test(text)) return 'hook-blocked';
    const head = text.slice(0, BLOCK_HEAD);
    const block = BLOCKS.find((b) => b.regex.test(head));
    if (block !== undefined) return block.kind;
  }
  return TRUNCATED.test(text) ? 'truncated' : undefined;
}

/** The harness condition a user message reports (an interrupt), if any. */
export function harnessKindOfUserText(text: string): HarnessKind | undefined {
  return INTERRUPTED.test(text) ? 'interrupted' : undefined;
}
