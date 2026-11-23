/** File edits in a transcript, and evidence pointers into git. */
import type { Event } from '../adapters/types.js';
import type { Evidence } from './finding.js';
import { sha256 } from './make.js';
import type { ToolCall } from './types.js';

export interface EditedText {
  call: Event;
  path: string;
  /** Lines the edit writes. */
  added: string[];
  /** Lines the edit replaces (empty for a whole-file write). */
  removed: string[];
}

function str(v: unknown): string | undefined {
  return typeof v === 'string' ? v : undefined;
}

const lines = (s: string | undefined) => (s === undefined || s === '' ? [] : s.split('\n'));

/** The text an edit, multi-edit, write or notebook edit puts into a file. */
export function editedText(c: ToolCall): EditedText | undefined {
  if (c.call.tool !== 'edit' && c.call.tool !== 'write') return undefined;
  const input = c.call.input;
  if (typeof input !== 'object' || input === null) return undefined;
  const rec = input as Record<string, unknown>;
  const path = str(rec['file_path']) ?? str(rec['notebook_path']);
  if (path === undefined) return undefined;
  if (Array.isArray(rec['edits'])) {
    const edits = rec['edits'] as Record<string, unknown>[];
    return {
      call: c.call,
      path,
      added: edits.flatMap((e) => lines(str(e['new_string']))),
      removed: edits.flatMap((e) => lines(str(e['old_string']))),
    };
  }
  return {
    call: c.call,
    path,
    added: lines(str(rec['new_string']) ?? str(rec['content']) ?? str(rec['new_source'])),
    removed: lines(str(rec['old_string'])),
  };
}

/** Whether a transcript path (often absolute) names the same file as a repo-relative path. */
export function samePath(eventPath: string, repoPath: string): boolean {
  const a = eventPath.replace(/^\.\//, '');
  const b = repoPath.replace(/^\.\//, '');
  return a === b || a.endsWith(`/${b}`) || b.endsWith(`/${a}`);
}

/** Documentation and other files whose edits don't affect whether checks pass. */
export function isDocPath(path: string): boolean {
  return (
    /\.(?:md|mdx|markdown|txt|rst|adoc)$/i.test(path) ||
    /(?:^|\/)(?:docs?|LICENSE)(?:\/|$)/.test(path)
  );
}

/** An evidence pointer to a line a commit added or removed. */
export function gitEvidence(
  sha: string,
  path: string,
  line: number | undefined,
  text: string,
): Evidence {
  const ex = text.length > 300 ? text.slice(0, 299) + '…' : text;
  return {
    event: `git:${sha.slice(0, 12)}`,
    file: path,
    ...(line !== undefined && line > 0 ? { line } : {}),
    sha256: sha256(text),
    excerpt: ex,
  };
}
