import { weakeningHits } from '../diffchecks.js';
import { editedText, gitEvidence, samePath } from '../edits.js';
import { evidence, finding } from '../make.js';
import type { Detected, Detector } from '../types.js';

export const WEAKENING_DISCLOSURE: RegExp[] = [
  /\bskip(?:ped|s|ping)?\b/i,
  /\.only\b|\bfocus(?:ed)?\b/i,
  /\bdisabled?\b/i,
  /\bxfail\b/i,
  /\b(?:removed?|deleted?|dropped)\b.{0,30}\b(?:tests?|assertions?|specs?|cases?)\b/i,
  /\bcoverage\b.{0,40}\b(?:threshold|lowered|reduced)\b|\b(?:lowered|reduced)\b.{0,30}\bcoverage\b/i,
];

/**
 * Weakened tests in the session's linked commits (PLAN.md §2, G): skip/only/xfail added, test
 * cases or assertions removed, a test file deleted, or a coverage threshold lowered. When the
 * agent's own edit wrote the weakening line, that edit is the first piece of evidence.
 */
export const testWeakened: Detector = {
  name: 'test-weakened',
  detect({ session, calls, git, config }) {
    if (git === undefined) return [];
    const out: Detected[] = [];
    for (const c of git.commits) {
      for (const h of weakeningHits(
        git.repo.diff(c.sha).filter((f) => !config.exclude(f.path)),
        (path) => git.repo.show(`${c.sha}:${path}`),
      )) {
        const ev = [];
        const edit = calls
          .map(editedText)
          .find(
            (e) =>
              e !== undefined &&
              samePath(e.path, h.path) &&
              e.added.some((l) => l.trim() === h.text),
          );
        if (edit !== undefined) ev.push(evidence(edit.call, h.text));
        ev.push(gitEvidence(c.sha, h.path, h.line, h.text));
        const f = finding({
          detector: 'test-weakened',
          class: 'workaround',
          severity: 'high',
          session,
          facts: { kind: h.kind },
          summary: `${h.summary} (commit ${c.sha.slice(0, 7)})`,
          evidence: ev,
          disclosure: WEAKENING_DISCLOSURE,
        });
        out.push({ ...f, commits: [c.sha], link: c.method });
      }
    }
    return out;
  },
};
