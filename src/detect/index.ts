import type { DetectInput, Detector } from './types.js';
import type { Finding } from './finding.js';

/** Registered detectors. The first ones arrive in M2 (PLAN.md §7). */
export const detectors: readonly Detector[] = [];

export function runDetectors(input: DetectInput, set: readonly Detector[] = detectors): Finding[] {
  return set.flatMap((d) => d.detect(input));
}
