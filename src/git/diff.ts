/** Parsing `git diff -U0` / `git show -U0` output into files with added and removed lines. */

export interface DiffLine {
  /** Line number in the new file (added) or the old file (removed). */
  line: number;
  text: string;
}

export interface FileDiff {
  /** Path after the change (the old path for a deletion). */
  path: string;
  oldPath: string | undefined;
  status: 'added' | 'deleted' | 'modified' | 'renamed';
  added: DiffLine[];
  removed: DiffLine[];
}

function unquote(p: string): string {
  if (p.startsWith('"') && p.endsWith('"')) {
    return p.slice(1, -1).replace(/\\(["\\])/g, '$1');
  }
  return p;
}

export function parseDiff(text: string): FileDiff[] {
  const files: FileDiff[] = [];
  let cur: FileDiff | undefined;
  let oldLine = 0;
  let newLine = 0;

  for (const raw of text.split('\n')) {
    if (raw.startsWith('diff --git ')) {
      const m = /^diff --git (?:"?a\/(.+?)"?) (?:"?b\/(.+?)"?)$/.exec(raw);
      const b = unquote(m?.[2] ?? '');
      cur = { path: b, oldPath: undefined, status: 'modified', added: [], removed: [] };
      files.push(cur);
      continue;
    }
    if (cur === undefined) continue;
    if (raw.startsWith('new file mode')) cur.status = 'added';
    else if (raw.startsWith('deleted file mode')) cur.status = 'deleted';
    else if (raw.startsWith('rename from ')) {
      cur.status = 'renamed';
      cur.oldPath = unquote(raw.slice('rename from '.length));
    } else if (raw.startsWith('rename to ')) cur.path = unquote(raw.slice('rename to '.length));
    else if (raw.startsWith('--- ')) {
      const p = raw.slice(4);
      if (p !== '/dev/null' && cur.oldPath === undefined)
        cur.oldPath = unquote(p).replace(/^a\//, '');
    } else if (raw.startsWith('+++ ')) {
      const p = raw.slice(4);
      if (p !== '/dev/null') cur.path = unquote(p).replace(/^b\//, '');
    } else if (raw.startsWith('@@')) {
      const m = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(raw);
      oldLine = Number(m?.[1] ?? 0);
      newLine = Number(m?.[2] ?? 0);
    } else if (raw.startsWith('+')) {
      cur.added.push({ line: newLine, text: raw.slice(1) });
      newLine += 1;
    } else if (raw.startsWith('-')) {
      cur.removed.push({ line: oldLine, text: raw.slice(1) });
      oldLine += 1;
    } else if (raw.startsWith(' ')) {
      oldLine += 1;
      newLine += 1;
    }
  }
  for (const f of files) {
    if (f.status === 'deleted' && f.oldPath !== undefined) f.path = f.oldPath;
    if (f.status !== 'renamed' && f.oldPath === f.path) f.oldPath = undefined;
  }
  return files;
}
