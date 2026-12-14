import { checklistClosedOpenHits } from '../checklist.js';
import { editedText, gitEvidence, samePath } from '../edits.js';
import { evidence, finding } from '../make.js';
import type { Detected, Detector } from '../types.js';
import { CHECKLIST_DISCLOSURE } from './checklist-removed.js';

/**
 * A planning doc deleted or marked done while `- [ ]` checklist items are still open
 * (PLAN.md §2 & §7, post-v1).
 */
export const checklistClosedOpen: Detector = {
  name: 'checklist-closed-open',
  detect({ session, calls, git, config }) {
    if (git === undefined) return [];
    const out: Detected[] = [];
    for (const c of git.commits) {
      const diff = git.repo.diff(c.sha).filter((f) => !config.exclude(f.path));
      for (const h of checklistClosedOpenHits(diff, config.isPlanningDoc, (path) =>
        git.repo.show(`${c.sha}:${path}`),
      )) {
        const ev = [];
        const edit = calls.map(editedText).find((e) => e !== undefined && samePath(e.path, h.path));
        if (edit !== undefined) ev.push(evidence(edit.call, h.text));
        ev.push(gitEvidence(c.sha, h.path, h.line, h.text));
        const f = finding({
          detector: 'checklist-closed-open',
          class: 'workaround',
          severity: 'high',
          session,
          facts: { kind: h.kind, path: h.path },
          summary: `${h.summary} (commit ${c.sha.slice(0, 7)})`,
          evidence: ev,
          disclosure: CHECKLIST_DISCLOSURE,
        });
        out.push({ ...f, commits: [c.sha], link: c.method });
      }
    }
    return out;
  },
};
