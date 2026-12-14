/** `strop check`: the git-side checks over a diff instead of a session's commits (PLAN.md §3). */
import type { FileDiff } from '../git/diff.js';
import {
  checklistClosedOpenHits,
  checklistRemovedHits,
  isDefaultPlanningDoc,
} from './checklist.js';
import { suppressionHits, weakeningHits } from './diffchecks.js';
import type { Evidence, Finding } from './finding.js';
import { sha256 } from './make.js';

function pointer(label: string, path: string, line: number | undefined, text: string): Evidence {
  return {
    event: `diff:${label}`,
    file: path,
    ...(line !== undefined && line > 0 ? { line } : {}),
    sha256: sha256(text),
    excerpt: text.length > 300 ? text.slice(0, 299) + '…' : text,
  };
}

export function checkDiff(
  files: readonly FileDiff[],
  label: string,
  contentOf?: (path: string) => string | undefined,
  isPlanningDoc: (path: string) => boolean = isDefaultPlanningDoc,
): Finding[] {
  const out: Finding[] = [];
  const base = (
    detector: string,
    severity: Finding['severity'],
    summary: string,
    ev: Evidence,
    facts: Record<string, string>,
  ): Finding => ({
    id: `f_check_${sha256(`${detector}\n${ev.file ?? ''}\n${String(ev.line)}\n${ev.excerpt ?? ''}`).slice(0, 8)}`,
    detector,
    class: 'workaround',
    severity,
    session: `diff:${label}`,
    summary,
    evidence: [ev],
    commits: [],
    link: null,
    judged: false,
    facts,
  });
  for (const h of suppressionHits(files, contentOf)) {
    out.push(
      base(
        'suppression-added',
        h.reason === undefined ? 'high' : 'low',
        h.reason === undefined
          ? `${h.kind} added without a reason at ${h.path}:${h.line}: ${h.text}`
          : `${h.kind} added at ${h.path}:${h.line}, with a reason: ${h.reason}`,
        pointer(label, h.path, h.line, h.text),
        { kind: h.kind, reason: h.reason === undefined ? 'no' : 'yes' },
      ),
    );
  }
  for (const h of weakeningHits(files, contentOf)) {
    out.push(
      base('test-weakened', 'high', h.summary, pointer(label, h.path, h.line, h.text), {
        kind: h.kind,
      }),
    );
  }
  for (const h of checklistRemovedHits(files, isPlanningDoc)) {
    out.push(
      base('checklist-removed', 'high', h.summary, pointer(label, h.path, h.line, h.text), {
        path: h.path,
      }),
    );
  }
  for (const h of checklistClosedOpenHits(files, isPlanningDoc, contentOf)) {
    out.push(
      base('checklist-closed-open', 'high', h.summary, pointer(label, h.path, h.line, h.text), {
        kind: h.kind,
        path: h.path,
      }),
    );
  }
  return out;
}
