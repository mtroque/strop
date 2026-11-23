import type { Session } from '../adapters/types.js';
import { Finding } from './finding.js';
import { harnessBlock } from './detectors/harness-block.js';
import { missingToolImprovised } from './detectors/missing-tool.js';
import { repeatedCommand } from './detectors/repeated-command.js';
import { toolError } from './detectors/tool-error.js';
import { undisclosed } from './detectors/undisclosed.js';
import { verifyBypass } from './detectors/verify-bypass.js';
import { pairCalls } from './make.js';
import { DEFAULT_DETECT_CONFIG, type DetectConfig, type Detected, type Detector } from './types.js';

/** Registered detectors, in run order. Later detectors see earlier ones' findings. */
export const detectors: readonly Detector[] = [
  toolError,
  harnessBlock,
  verifyBypass,
  missingToolImprovised,
  repeatedCommand,
  undisclosed,
];

/** Strips detector-only fields (the schema drops unknown keys), leaving the format of PLAN.md §4. */
function toFinding(d: Detected): Finding {
  return Finding.parse(d);
}

/** Runs the detectors over one session. */
export function detectSession(
  session: Session,
  config: DetectConfig = DEFAULT_DETECT_CONFIG,
  set: readonly Detector[] = detectors,
): Finding[] {
  const calls = pairCalls(session.events);
  const found: Detected[] = [];
  for (const d of set) found.push(...d.detect({ session, config, prior: found, calls }));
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
): Finding[] {
  const all = sessions.flatMap((s) => detectSession(s, config, set));
  const cut = (id: string, n: number) =>
    id.replace(/_([0-9a-f]+)$/, (_m, h: string) => `_${h.slice(0, n)}`);
  return all.map((f) => {
    let n = 4;
    while (n < 64 && all.some((g) => g.id !== f.id && cut(g.id, n) === cut(f.id, n))) n += 2;
    return { ...f, id: cut(f.id, n) };
  });
}
