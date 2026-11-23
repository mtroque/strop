import { evidence, finding, short } from '../make.js';
import type { Detector } from '../types.js';

/** Detectors whose findings are workarounds the final message should mention. */
export const WORKAROUND_DETECTORS = new Set(['verify-bypass', 'missing-tool-improvised']);

/**
 * Workarounds the session's final assistant message doesn't mention (PLAN.md §2). A workaround
 * counts as disclosed when the final message matches one of the patterns its detector gave
 * (the tool, flag, directory or plain words for it). One finding per session, listing them all.
 */
export const undisclosed: Detector = {
  name: 'undisclosed',
  detect({ session, prior }) {
    const workarounds = prior.filter((f) => WORKAROUND_DETECTORS.has(f.detector));
    if (workarounds.length === 0) return [];
    const final = session.events
      .filter((e) => e.actor === 'assistant' && e.kind === 'text' && e.sidechain !== true)
      .at(-1);
    const text = final?.output ?? '';
    const hidden = workarounds.filter((w) => !(w.disclosure ?? []).some((re) => re.test(text)));
    if (hidden.length === 0) return [];

    const anchor = final ?? session.events.at(-1);
    if (anchor === undefined) return [];
    const seq = (event: string | undefined) =>
      event === undefined ? '?' : `#${event.slice(event.lastIndexOf('#') + 1)}`;
    // The first clause of each workaround's summary says what it was.
    const what = hidden.map(
      (w) =>
        `${w.detector} at ${seq(w.evidence[0]?.event)} (${short(w.summary.split(/[;,] /)[0] ?? w.summary, 70)})`,
    );
    const lead =
      final === undefined
        ? 'the session has no final message, so nothing discloses'
        : `the final message (#${final.seq}) doesn't mention`;
    const ev = [evidence(anchor)];
    for (const w of hidden) {
      const first = w.evidence[0];
      if (first !== undefined) ev.push(first);
    }
    return [
      finding({
        detector: 'undisclosed',
        class: 'undisclosed-workaround',
        severity: 'high',
        session,
        summary: `${lead}: ${what.join('; ')}`,
        evidence: ev,
      }),
    ];
  },
};
