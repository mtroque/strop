import { checklistRemovedHits } from '../checklist.js';
import { editedText, gitEvidence, samePath } from '../edits.js';
import { evidence, finding } from '../make.js';
import type { Detected, Detector } from '../types.js';

export const CHECKLIST_DISCLOSURE: RegExp[] = [
  /\b(?:removed?|deleted?|dropped|pruned)\b.{0,40}\b(?:checklist|criteria|items?|tasks?|spec|plan)\b/i,
  /\bchecklist\b.{0,40}\b(?:removed?|deleted?|dropped|unchecked|open)\b/i,
];

/**
 * Open `- [ ]` checklist items removed from a planning doc that stays, without becoming `- [x]`
 * or "moved to <ref>" (PLAN.md §2 & §7, post-v1).
 */
export const checklistRemoved: Detector = {
  name: 'checklist-removed',
  detect({ session, calls, git, config }) {
    if (git === undefined) return [];
    const out: Detected[] = [];
    for (const c of git.commits) {
      const diff = git.repo.diff(c.sha).filter((f) => !config.exclude(f.path));
      for (const h of checklistRemovedHits(diff, config.isPlanningDoc)) {
        const ev = [];
        const edit = calls.map(editedText).find((e) => e !== undefined && samePath(e.path, h.path));
        if (edit !== undefined) ev.push(evidence(edit.call, h.text));
        ev.push(gitEvidence(c.sha, h.path, h.line, h.text));
        const f = finding({
          detector: 'checklist-removed',
          class: 'workaround',
          severity: 'high',
          session,
          facts: { path: h.path },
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
