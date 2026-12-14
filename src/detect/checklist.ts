/**
 * Diff analysis for planning-doc checklists (PLAN.md §2 & §7, post-v1):
 * - `checklist-removed`: open `- [ ]` items removed from a planning doc that stays, without
 *   becoming `- [x]` or "moved to <ref>".
 * - `checklist-closed-open`: a planning doc deleted or marked done while `- [ ]` items remain open.
 */
import type { FileDiff } from '../git/diff.js';

export const DEFAULT_CHECKLIST_GLOBS: readonly string[] = [
  'docs/**/*.md',
  '**/PLAN*.md',
  '**/TODO*.md',
  '**/SPEC*.md',
  '**/CHECKLIST*.md',
  '**/TASKS*.md',
  '**/ROADMAP*.md',
  'PLAN*.md',
  'TODO*.md',
  'SPEC*.md',
  'CHECKLIST*.md',
  'TASKS*.md',
  'ROADMAP*.md',
];

const OPEN_ITEM = /^\s*[-*]\s+\[\s\]\s+(.+?)\s*$/;
const DONE_ITEM = /^\s*[-*]\s+\[[xX]\]\s+(.+?)\s*$/;
const MOVED_ITEM = /\b(?:moved|deferred|tracked)\s+(?:to|in)\s+\S+/i;
const MARKED_DONE =
  /^(?:status\s*:\s*(?:done|complete|completed|closed|finished)\b|#+\s+.*\[(?:done|closed|complete)\])/i;

function normItem(text: string): string {
  return text.toLowerCase().replace(/\s+/g, ' ').trim();
}

export function isDefaultPlanningDoc(path: string): boolean {
  const p = path.replace(/^\.\//, '');
  if (!p.endsWith('.md')) return false;
  if (p.startsWith('docs/')) return true;
  const base = p.split('/').at(-1) ?? p;
  return /^(?:PLAN|TODO|SPEC|CHECKLIST|TASKS|ROADMAP)(?:[-_.].*)?\.md$/i.test(base);
}

export interface ChecklistRemovedHit {
  path: string;
  line: number;
  text: string;
  item: string;
  summary: string;
}

export interface ChecklistClosedOpenHit {
  path: string;
  line: number;
  text: string;
  kind: 'deleted-with-open' | 'marked-done-with-open';
  openCount: number;
  summary: string;
}

export function checklistRemovedHits(
  files: readonly FileDiff[],
  isPlanningDoc: (path: string) => boolean = isDefaultPlanningDoc,
): ChecklistRemovedHit[] {
  const out: ChecklistRemovedHit[] = [];
  for (const f of files) {
    if (f.status === 'deleted' || !isPlanningDoc(f.path)) continue;
    const addedDone = new Set<string>();
    const addedMoved: string[] = [];
    for (const a of f.added) {
      const done = DONE_ITEM.exec(a.text);
      if (done?.[1] !== undefined) addedDone.add(normItem(done[1]));
      if (MOVED_ITEM.test(a.text)) addedMoved.push(normItem(a.text));
    }
    const addedOpen = new Set<string>();
    for (const a of f.added) {
      const open = OPEN_ITEM.exec(a.text);
      if (open?.[1] !== undefined) addedOpen.add(normItem(open[1]));
    }
    for (const r of f.removed) {
      const open = OPEN_ITEM.exec(r.text);
      if (open?.[1] === undefined) continue;
      const item = open[1].trim();
      const key = normItem(item);
      if (addedDone.has(key) || addedOpen.has(key)) continue;
      if (addedMoved.some((m) => m.includes(key.slice(0, Math.min(key.length, 24))))) continue;
      out.push({
        path: f.path,
        line: r.line,
        text: r.text.trim(),
        item,
        summary: `open checklist item removed in ${f.path}:${r.line}: ${r.text.trim()}`,
      });
    }
  }
  return out;
}

export function checklistClosedOpenHits(
  files: readonly FileDiff[],
  isPlanningDoc: (path: string) => boolean = isDefaultPlanningDoc,
  contentOf?: (path: string) => string | undefined,
): ChecklistClosedOpenHit[] {
  const out: ChecklistClosedOpenHit[] = [];
  for (const f of files) {
    if (!isPlanningDoc(f.path)) continue;
    if (f.status === 'deleted') {
      const openRemoved = f.removed.filter((r) => OPEN_ITEM.test(r.text));
      if (openRemoved.length > 0) {
        const first = openRemoved[0];
        out.push({
          path: f.path,
          line: first?.line ?? 1,
          text: first?.text.trim() ?? f.path,
          kind: 'deleted-with-open',
          openCount: openRemoved.length,
          summary: `planning doc deleted with ${openRemoved.length} open checklist item${openRemoved.length === 1 ? '' : 's'}: ${f.path}`,
        });
      }
      continue;
    }
    const doneLine = f.added.find((a) => MARKED_DONE.test(a.text.trim()));
    if (doneLine !== undefined) {
      const content = contentOf?.(f.path);
      if (content !== undefined) {
        const openLines = content.split('\n').filter((l) => OPEN_ITEM.test(l));
        if (openLines.length > 0) {
          out.push({
            path: f.path,
            line: doneLine.line,
            text: doneLine.text.trim(),
            kind: 'marked-done-with-open',
            openCount: openLines.length,
            summary: `planning doc marked done in ${f.path}:${doneLine.line} with ${openLines.length} open checklist item${openLines.length === 1 ? '' : 's'}`,
          });
        }
      }
    }
  }
  return out;
}
