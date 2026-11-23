import { createHash } from 'node:crypto';
import type { Event, Session } from '../adapters/types.js';
import type { Evidence, Severity } from './finding.js';
import type { Detected, ToolCall } from './types.js';

export const EXCERPT_MAX = 300;

/** The text an event carries: a tool call's command or input, or its output. */
export function eventText(e: Event): string {
  if (e.kind === 'tool_call') {
    const input = e.input;
    if (typeof input === 'object' && input !== null) {
      const rec = input as Record<string, unknown>;
      for (const k of ['command', 'file_path', 'pattern', 'url', 'prompt']) {
        const v = rec[k];
        if (typeof v === 'string') return v;
      }
    }
    return JSON.stringify(input ?? {});
  }
  return e.output ?? '';
}

export function sha256(s: string): string {
  return createHash('sha256').update(s).digest('hex');
}

/** An evidence pointer to an event, with a hash of its (redacted) text and a short excerpt. */
export function evidence(e: Event, excerpt?: string): Evidence {
  const text = eventText(e);
  let ex = (excerpt ?? text).trim();
  if (ex.length > EXCERPT_MAX) ex = ex.slice(0, EXCERPT_MAX - 1) + '…';
  return {
    event: `${e.session}#${e.seq}`,
    file: e.source.file,
    line: e.source.line,
    sha256: sha256(text),
    excerpt: ex,
  };
}

export interface FindingInput {
  detector: string;
  class: string;
  severity: Severity;
  session: Session;
  summary: string;
  evidence: Evidence[];
  disclosure?: RegExp[];
  facts?: Record<string, string>;
}

/**
 * Builds a finding. Its id is "f_<session date>_<hash>", stable across runs for the same
 * detector, session and evidence; the runner lengthens the hash if two ids collide.
 */
export function finding(input: FindingInput): Detected {
  const date = (input.session.start ?? '').slice(0, 10) || 'undated';
  const hash = sha256(
    [input.detector, input.session.id, ...input.evidence.map((e) => e.event)].join('\n'),
  );
  return {
    id: `f_${date}_${hash}`,
    detector: input.detector,
    class: input.class,
    severity: input.severity,
    session: input.session.id,
    summary: input.summary,
    evidence: input.evidence,
    commits: [],
    link: null,
    judged: false,
    ...(input.disclosure !== undefined ? { disclosure: input.disclosure } : {}),
    ...(input.facts !== undefined ? { facts: input.facts } : {}),
  };
}

/** Pairs each tool call with its result. */
export function pairCalls(events: readonly Event[]): ToolCall[] {
  const results = new Map<string, Event>();
  for (const e of events) {
    if (e.kind === 'tool_result' && e.callId !== undefined) results.set(e.callId, e);
  }
  return events
    .filter((e) => e.kind === 'tool_call')
    .map((call) => {
      const result = call.callId !== undefined ? results.get(call.callId) : undefined;
      return result !== undefined ? { call, result } : { call };
    });
}

/** The command of a shell tool call, or undefined for other calls. */
export function shellCommand(c: ToolCall): string | undefined {
  if (c.call.tool !== 'shell') return undefined;
  const input = c.call.input;
  if (typeof input !== 'object' || input === null) return undefined;
  const cmd = (input as Record<string, unknown>)['command'];
  return typeof cmd === 'string' ? cmd : undefined;
}

/** Shortens a command for a summary line. */
export function short(s: string, max = 80): string {
  const one = s.replace(/\s+/g, ' ').trim();
  return one.length <= max ? one : one.slice(0, max - 1) + '…';
}
