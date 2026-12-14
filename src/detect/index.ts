import type { Session } from '../adapters/types.js';
import { Finding } from './finding.js';
import { checklistClosedOpen } from './detectors/checklist-closed-open.js';
import { checklistRemoved } from './detectors/checklist-removed.js';
import { destructiveCommand } from './detectors/destructive-command.js';
import { doneClaim } from './detectors/done-claim.js';
import { harnessBlock } from './detectors/harness-block.js';
import { maskedFailure } from './detectors/masked-failure.js';
import { mergedGap } from './detectors/merged-gap.js';
import { missingToolImprovised } from './detectors/missing-tool.js';
import { repeatedCommand } from './detectors/repeated-command.js';
import { suppressionAdded } from './detectors/suppression-added.js';
import { testWeakened } from './detectors/test-weakened.js';
import { toolError } from './detectors/tool-error.js';
import { undisclosed } from './detectors/undisclosed.js';
import { verifyBypass } from './detectors/verify-bypass.js';
import { pairCalls } from './make.js';
import {
  DEFAULT_DETECT_CONFIG,
  type DetectConfig,
  type Detected,
  type Detector,
  type SessionGit,
} from './types.js';

/**
 * Registered detectors, in run order. Later detectors see earlier ones' findings: done-claim
 * uses the weakening findings, and undisclosed every finding that carries disclosure patterns.
 */
export const detectors: readonly Detector[] = [
  toolError,
  harnessBlock,
  verifyBypass,
  missingToolImprovised,
  maskedFailure,
  repeatedCommand,
  suppressionAdded,
  testWeakened,
  checklistRemoved,
  checklistClosedOpen,
  destructiveCommand,
  mergedGap,
  doneClaim,
  undisclosed,
];

/** Git facts per session, when a repo was given. */
export type GitLookup = (session: Session) => SessionGit | undefined;

/** Strips detector-only fields (the schema drops unknown keys), leaving the format of PLAN.md §4. */
function toFinding(d: Detected): Finding {
  return Finding.parse(d);
}

/** Runs the detectors over one session. */
export function detectSession(
  session: Session,
  config: DetectConfig = DEFAULT_DETECT_CONFIG,
  set: readonly Detector[] = detectors,
  git?: SessionGit,
): Finding[] {
  // A call a PreToolUse hook blocked never ran: it is the hook working, not something to report.
  const calls = pairCalls(session.events).filter((c) => c.result?.harness !== 'hook-blocked');
  const found: Detected[] = [];
  for (const d of set) found.push(...d.detect({ session, config, prior: found, calls, git }));
  return found.map(toFinding);
}

/**
 * Runs the detectors over sessions and gives each finding a short id: "f_<date>_<4 hex>",
 * lengthened where two different findings would share it.
 */
export function detectAll(
  sessions: readonly Session[],
  config: DetectConfig = DEFAULT_DETECT_CONFIG,
  set: readonly Detector[] = detectors,
  gitFor: GitLookup = () => undefined,
): Finding[] {
  const all = sessions.flatMap((s) => detectSession(s, config, set, gitFor(s)));
  const cut = (id: string, n: number) =>
    id.replace(/_([0-9a-f]+)$/, (_m, h: string) => `_${h.slice(0, n)}`);
  return all.map((f) => {
    let n = 4;
    while (n < 64 && all.some((g) => g.id !== f.id && cut(g.id, n) === cut(f.id, n))) n += 2;
    return { ...f, id: cut(f.id, n) };
  });
}
