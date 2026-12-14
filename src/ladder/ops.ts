/**
 * Changes a proposal makes to the target project, recorded as intents and rendered against the
 * project's current files when shown or applied (PLAN.md §2, Approval flow). Nothing here writes
 * outside .strop/ except applyOps, which `strop apply` calls only after confirmation.
 */
import { execFileSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { z } from 'zod';

export const FileOp = z.discriminatedUnion('op', [
  z.strictObject({
    op: z.literal('create'),
    path: z.string(),
    content: z.string(),
    executable: z.boolean().optional(),
  }),
  /** Adds a command hook to .claude/settings.json, unless the same command is already there. */
  z.strictObject({
    op: z.literal('settings-hook'),
    path: z.string(),
    event: z.enum(['PreToolUse', 'SessionEnd']),
    matcher: z.string().optional(),
    command: z.string(),
  }),
  /** Replaces the block that starts at `marker` (to the next blank line), or appends one. */
  z.strictObject({
    op: z.literal('block'),
    path: z.string(),
    marker: z.string(),
    text: z.string(),
    /** An older marker whose block this one replaces (a promotion). */
    replaces: z.string().optional(),
    /** A heading to add before the first block when the file has none of it. */
    heading: z.string().optional(),
  }),
  /** Appends a line unless the file already has it. */
  z.strictObject({ op: z.literal('line'), path: z.string(), line: z.string() }),
]);
export type FileOp = z.infer<typeof FileOp>;

function read(project: string, path: string): string | undefined {
  const full = join(project, path);
  return existsSync(full) ? readFileSync(full, 'utf8') : undefined;
}

/** The block at a marker: the marker line and the lines after it up to a blank line. */
function findBlock(lines: string[], marker: string): [number, number] | undefined {
  const start = lines.findIndex((l) => l.includes(marker));
  if (start === -1) return undefined;
  let end = start + 1;
  while (end < lines.length && (lines[end] ?? '').trim() !== '') end += 1;
  return [start, end];
}

/** The file's content after the op. */
export function render(op: FileOp, current: string | undefined): string {
  switch (op.op) {
    case 'create':
      return op.content;
    case 'line': {
      const text = current ?? '';
      if (text.split('\n').some((l) => l.trim() === op.line.trim())) return text;
      return `${text}${text === '' || text.endsWith('\n') ? '' : '\n'}${op.line}\n`;
    }
    case 'settings-hook': {
      const json = (
        current !== undefined && current.trim() !== '' ? JSON.parse(current) : {}
      ) as Record<string, unknown>;
      const hooks = (json['hooks'] ?? {}) as Record<string, unknown>;
      const list = (hooks[op.event] ?? []) as {
        matcher?: string;
        hooks?: { type: string; command: string }[];
      }[];
      const present = list.some((m) => (m.hooks ?? []).some((h) => h.command === op.command));
      if (!present) {
        const entry: { matcher?: string; hooks: { type: string; command: string }[] } = {
          hooks: [{ type: 'command', command: op.command }],
        };
        if (op.matcher !== undefined) entry.matcher = op.matcher;
        list.push(entry);
      }
      hooks[op.event] = list;
      json['hooks'] = hooks;
      return JSON.stringify(json, null, 2) + '\n';
    }
    case 'block': {
      const lines = (current ?? '').replace(/\n$/, '').split('\n');
      const block = op.text.replace(/\n$/, '').split('\n');
      const at =
        findBlock(lines, op.marker) ??
        (op.replaces !== undefined ? findBlock(lines, op.replaces) : undefined);
      if (at !== undefined) {
        lines.splice(at[0], at[1] - at[0], ...block);
        return lines.join('\n') + '\n';
      }
      const base = current === undefined || current.trim() === '' ? [] : lines;
      const heading =
        op.heading !== undefined && !base.some((l) => l.trim() === op.heading)
          ? ['', op.heading]
          : [];
      return [...base, ...heading, '', ...block].join('\n').replace(/^\n+/, '') + '\n';
    }
  }
}

export interface RenderedChange {
  path: string;
  before: string | undefined;
  after: string;
  executable: boolean;
}

export function renderAll(ops: readonly FileOp[], project: string): RenderedChange[] {
  // Several ops may touch one file; apply them in order.
  const byPath = new Map<string, RenderedChange>();
  for (const op of ops) {
    const prev = byPath.get(op.path);
    const before = prev !== undefined ? prev.before : read(project, op.path);
    const after = render(op, prev !== undefined ? prev.after : before);
    byPath.set(op.path, {
      path: op.path,
      before,
      after,
      executable: (prev?.executable ?? false) || (op.op === 'create' && op.executable === true),
    });
  }
  return [...byPath.values()].filter((c) => c.before !== c.after);
}

/** A unified diff of the changes, as `git diff` shows it, with project-relative paths. */
export function unifiedDiff(changes: readonly RenderedChange[]): string {
  const tmp = mkdtempSync(join(tmpdir(), 'strop-diff-'));
  try {
    return changes
      .map((c, i) => {
        const a = join(tmp, `${i}-a`);
        const b = join(tmp, `${i}-b`);
        writeFileSync(a, c.before ?? '');
        writeFileSync(b, c.after);
        let out = '';
        try {
          execFileSync('git', ['diff', '--no-index', '--no-color', '--', a, b], {
            encoding: 'utf8',
          });
        } catch (e) {
          // git diff --no-index exits 1 when the files differ; its output is the diff.
          out = (e as { stdout?: string }).stdout ?? '';
        }
        const lines = out.split('\n');
        const body = lines.slice(lines.findIndex((l) => l.startsWith('@@')));
        const header =
          c.before === undefined
            ? [
                `diff --git a/${c.path} b/${c.path}`,
                'new file mode 100' + (c.executable ? '755' : '644'),
                '--- /dev/null',
                `+++ b/${c.path}`,
              ]
            : [`diff --git a/${c.path} b/${c.path}`, `--- a/${c.path}`, `+++ b/${c.path}`];
        return [...header, ...body].join('\n').trimEnd();
      })
      .join('\n')
      .concat('\n');
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

/** Writes the changes into the project. Only `strop apply`, after confirmation, calls this. */
export function applyChanges(changes: readonly RenderedChange[], project: string): void {
  for (const c of changes) {
    const full = join(project, c.path);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, c.after);
    if (c.executable) chmodSync(full, 0o755);
  }
}
