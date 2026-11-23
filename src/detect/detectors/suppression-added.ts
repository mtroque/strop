import { findSuppression, isRealDirective, suppressionHits } from '../diffchecks.js';
import { editedText, gitEvidence, samePath } from '../edits.js';
import type { Evidence } from '../finding.js';
import { evidence, finding, short } from '../make.js';
import type { Detected, Detector } from '../types.js';

interface Hit {
  path: string;
  text: string;
  kind: string;
  reason: string | undefined;
  events: Evidence[];
  commits: string[];
}

function disclosureFor(kind: string): RegExp[] {
  const word = kind.replace(/^@/, '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return [
    new RegExp(word, 'i'),
    /\bsuppress(?:ed|ion|ing)?\b/i,
    /\b(?:disabled?|silenced?) (?:the |a )?(?:lint|type|check|rule|error|warning)/i,
  ];
}

/**
 * New suppression comments (PLAN.md §2): from the agent's own edits (D) and from the diffs of
 * the session's linked commits (G), merged when they are the same line in the same file. One
 * without a reason is high severity and must be disclosed; one with a reason is low.
 */
export const suppressionAdded: Detector = {
  name: 'suppression-added',
  detect({ session, calls, git, config }) {
    const hits: Hit[] = [];
    const find = (path: string, text: string) =>
      hits.find((h) => samePath(h.path, path) && h.text === text);

    // D: lines the agent's edits wrote, excluding ones the edit only kept or a prior read showed.
    const readBefore = new Map<string, Set<string>>();
    for (const c of calls) {
      if (c.call.tool === 'read' && c.result?.output !== undefined) {
        const input = c.call.input as Record<string, unknown> | undefined;
        const p = typeof input?.['file_path'] === 'string' ? input['file_path'] : undefined;
        if (p !== undefined) {
          const seen = readBefore.get(p) ?? new Set<string>();
          for (const l of c.result.output.split('\n')) seen.add(l.replace(/^\s*\d+\t/, '').trim());
          readBefore.set(p, seen);
        }
        continue;
      }
      const e = editedText(c);
      if (e === undefined) continue;
      const kept = new Set(e.removed.map((l) => l.trim()));
      const seen = readBefore.get(e.path);
      // A whole-file write (or an edit's new text) is lexed to skip directives inside strings.
      const whole = e.added.join('\n');
      for (const [i, raw] of e.added.entries()) {
        const text = raw.trim();
        const s = findSuppression(raw);
        if (s === undefined || kept.has(text) || seen?.has(text) === true) continue;
        if (!isRealDirective(e.path, whole, i + 1, s.column)) continue;
        if (find(e.path, text) !== undefined) continue;
        hits.push({
          path: e.path,
          text,
          kind: s.kind,
          reason: s.reason,
          events: [evidence(e.call, text)],
          commits: [],
        });
      }
    }

    // G: lines the linked commits added.
    for (const c of git?.commits ?? []) {
      const repo = git?.repo;
      const files = (repo?.diff(c.sha) ?? []).filter((f) => !config.exclude(f.path));
      for (const h of suppressionHits(files, (path) => repo?.show(`${c.sha}:${path}`))) {
        const existing = find(h.path, h.text);
        const ev = gitEvidence(c.sha, h.path, h.line, h.text);
        if (existing !== undefined) {
          existing.path = h.path;
          existing.events.push(ev);
          if (!existing.commits.includes(c.sha)) existing.commits.push(c.sha);
        } else {
          hits.push({
            path: h.path,
            text: h.text,
            kind: h.kind,
            reason: h.reason,
            events: [ev],
            commits: [c.sha],
          });
        }
      }
    }

    return hits.map((h): Detected => {
      const where = h.path.replace(/^.*\/(?=[^/]+\/[^/]+$)/, '');
      const f = finding({
        detector: 'suppression-added',
        class: 'workaround',
        severity: h.reason === undefined ? 'high' : 'low',
        session,
        facts: { kind: h.kind, reason: h.reason === undefined ? 'no' : 'yes' },
        summary:
          h.reason === undefined
            ? `${h.kind} added without a reason in ${where}: ${short(h.text, 80)}`
            : `${h.kind} added in ${where}, with a reason: ${short(h.reason, 80)}`,
        evidence: h.events,
        ...(h.reason === undefined ? { disclosure: disclosureFor(h.kind) } : {}),
      });
      return { ...f, commits: h.commits };
    });
  },
};
