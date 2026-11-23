/**
 * `strop digest`: a condensed, readable view of one session. Each tool call is printed with its
 * result under it; failed calls are marked with their exit code and show more of their output.
 * Every line starts with the event's seq and transcript line, the evidence pointers findings use.
 */
import type { Event, Session } from '../adapters/types.js';
import { classifyError, isExpectedFailure, isFailure } from '../detect/categories.js';
import type { CategoryRule } from '../detect/types.js';

const HARNESS_LABEL: Record<string, string> = {
  'refused-unverifiable': 'refused by the harness (too complex to verify)',
  'permission-denied': 'denied by permission settings',
  'classifier-blocked': 'blocked by the auto-mode classifier',
  'user-rejected': 'rejected by the user',
  interrupted: 'interrupted',
};

export interface DigestOptions {
  /** Maximum line width; ignored with full. */
  width?: number;
  /** Print text and output in full. */
  full?: boolean;
  /** Lines of output shown for a failed call. */
  errorLines?: number;
  /** Extra error categories from the project config. */
  categories?: readonly CategoryRule[];
}

function oneLine(s: string): string {
  return s.replace(/\s*\n\s*/g, ' ⏎ ').trim();
}

function str(v: unknown): string | undefined {
  return typeof v === 'string' ? v : undefined;
}

/** A short description of a tool call's input. */
export function describeCall(e: Event): string {
  const input =
    typeof e.input === 'object' && e.input !== null ? (e.input as Record<string, unknown>) : {};
  const pick =
    str(input['command']) ??
    str(input['file_path']) ??
    str(input['notebook_path']) ??
    str(input['pattern']) ??
    str(input['url']) ??
    str(input['query']) ??
    str(input['description']) ??
    str(input['prompt']);
  if (pick !== undefined) {
    const extra =
      e.tool === 'search' && str(input['path']) !== undefined
        ? ` in ${str(input['path']) ?? ''}`
        : '';
    return pick + extra;
  }
  const json = JSON.stringify(e.input ?? {});
  return json === '{}' ? '' : json;
}

function fmtTime(ts: string | undefined): string {
  return ts === undefined
    ? '?'
    : ts
        .replace('T', ' ')
        .replace(/\.\d+Z$/, 'Z')
        .replace(/Z$/, ' UTC');
}

function duration(start: string | undefined, end: string | undefined): string {
  if (start === undefined || end === undefined) return '';
  const s = Math.round((Date.parse(end) - Date.parse(start)) / 1000);
  if (Number.isNaN(s)) return '';
  if (s < 120) return `${s}s`;
  if (s < 7200) return `${Math.round(s / 60)}m`;
  return `${(s / 3600).toFixed(1)}h`;
}

export function formatDigest(session: Session, opts: DigestOptions = {}): string {
  const width = opts.full === true ? Infinity : (opts.width ?? 120);
  const errorLines = opts.errorLines ?? 4;
  const clip = (s: string, room: number) =>
    s.length <= room ? s : s.slice(0, Math.max(0, room - 1)) + '…';

  const events = session.events;
  const results = new Map<string, Event>();
  for (const e of events)
    if (e.kind === 'tool_result' && e.callId !== undefined) results.set(e.callId, e);
  const calls = events.filter((e) => e.kind === 'tool_call');
  const failed = calls.filter((c) => c.callId !== undefined && isFailure(results.get(c.callId)));
  const count = (pred: (e: Event) => boolean) => events.filter(pred).length;
  const harnessCounts = new Map<string, number>();
  for (const e of events) {
    if (e.harness !== undefined)
      harnessCounts.set(e.harness, (harnessCounts.get(e.harness) ?? 0) + 1);
  }
  const harnessLine =
    harnessCounts.size === 0
      ? []
      : [
          `harness  ${[...harnessCounts]
            .sort(([a], [b]) => a.localeCompare(b))
            .map(([k, n]) => `${k} ${n}`)
            .join(', ')}`,
        ];

  const out: string[] = [
    `session  ${session.id}`,
    ...(session.title !== undefined ? [`title    ${session.title}`] : []),
    `file     ${session.file}`,
    `cwd      ${session.cwd ?? '?'}    branch ${session.branches.join(' → ') || '?'}`,
    `time     ${fmtTime(session.start)} → ${fmtTime(session.end)}` +
      (duration(session.start, session.end) ? ` (${duration(session.start, session.end)})` : ''),
    `events   ${events.length}: ${count((e) => e.actor === 'user' && e.kind === 'text')} user, ` +
      `${count((e) => e.actor === 'assistant' && e.kind === 'text')} assistant, ` +
      `${calls.length} tool calls (${failed.length} failed)` +
      (count((e) => e.sidechain === true) > 0
        ? `, ${count((e) => e.sidechain === true)} in subagents`
        : ''),
    ...harnessLine,
    '',
  ];

  const seqW = String(events.at(-1)?.seq ?? 0).length + 1;
  const lineW = String(Math.max(0, ...events.map((e) => e.source.line))).length + 1;
  const prefix = (e: Event) =>
    `${`#${e.seq}`.padEnd(seqW)} ${`L${e.source.line}`.padEnd(lineW)} ${e.sidechain === true ? '↳ ' : ''}`;
  const labelW = 10;
  const indent = ' '.repeat(seqW + lineW + 2 + labelW);

  for (const e of events) {
    if (e.kind === 'tool_result') {
      // Printed under its call; a result with no call in this session is printed on its own.
      if (e.callId !== undefined && calls.some((c) => c.callId === e.callId)) continue;
    }
    const head = prefix(e);
    if (e.kind === 'tool_call') {
      const label = (e.tool ?? 'tool').padEnd(labelW - 1);
      out.push(clip(`${head}${label} ${oneLine(describeCall(e))}`, width));
      const r = e.callId !== undefined ? results.get(e.callId) : undefined;
      if (r === undefined) {
        out.push(`${indent}(no result)`);
        continue;
      }
      const text = r.output ?? '';
      const command =
        e.tool === 'shell' && typeof e.input === 'object' && e.input !== null
          ? (e.input as Record<string, unknown>)['command']
          : undefined;
      const blocked = r.harness !== undefined ? HARNESS_LABEL[r.harness] : undefined;
      if (blocked !== undefined) {
        out.push(clip(`${indent}⊘ ${blocked}`, width));
      } else if (
        isFailure(r) &&
        isExpectedFailure(typeof command === 'string' ? command : undefined, r)
      ) {
        out.push(
          clip(
            `${indent}· exit ${r.exitCode ?? 1} (no match)${text.trim() ? `  ${oneLine(text.replace(/^(?:Error: )?Exit code \d+\n?/, ''))}` : ''}`,
            width,
          ),
        );
      } else if (isFailure(r)) {
        const body = text.replace(/^(?:Error: )?Exit code \d+\n?/, '');
        const lines = body.split('\n').filter((l) => l.trim() !== '');
        const shown = opts.full === true ? lines : lines.slice(0, errorLines);
        const category = classifyError(r, opts.categories);
        const tag = `${r.exitCode !== undefined ? `✗ exit ${r.exitCode}` : '✗ error'} [${category}]`;
        out.push(clip(`${indent}${tag}  ${shown[0] ?? ''}`, width));
        for (const l of shown.slice(1))
          out.push(clip(`${indent}${' '.repeat(tag.length + 2)}${l}`, width));
        if (shown.length < lines.length) {
          const more = lines.length - shown.length;
          out.push(
            `${indent}${' '.repeat(tag.length + 2)}… ${more} more line${more === 1 ? '' : 's'}`,
          );
        }
      } else if (text.trim() !== '') {
        const note = r.harness === 'truncated' ? '(truncated by the harness) ' : '';
        out.push(clip(`${indent}✓ ${note}${oneLine(text)}`, width));
      } else {
        out.push(`${indent}✓ (no output)`);
      }
      continue;
    }
    const label = (
      e.kind === 'tool_result' ? 'result' : e.kind === 'meta' ? 'meta' : e.actor
    ).padEnd(labelW - 1);
    out.push(clip(`${head}${label} ${oneLine(e.output ?? '')}`, width));
  }
  return out.join('\n');
}
