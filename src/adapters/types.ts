/**
 * The adapter boundary (PLAN.md §2, Inputs). Every agent adapter turns its own transcript
 * format into this normalized event stream, so detectors never see a raw format.
 */
export interface Event {
  /** Adapter-qualified id, e.g. "claude-code:<uuid>". */
  session: string;
  /** Order within the session, from 1. */
  seq: number;
  /** Where the event came from, for evidence pointers. Lines are 1-based. */
  source: { file: string; line: number };
  ts?: string;
  actor: 'user' | 'assistant' | 'tool' | 'system';
  kind: 'text' | 'tool_call' | 'tool_result' | 'meta';
  /** Normalized tool name: 'shell' | 'read' | 'write' | 'edit' | ... */
  tool?: string;
  /** Pairs a tool_call with its tool_result. */
  callId?: string;
  /** Tool input, e.g. { command } for shell. Redacted. */
  input?: unknown;
  /** Redacted output or text. */
  output?: string;
  isError?: boolean;
  exitCode?: number;
  /** Subagent work. */
  sidechain?: boolean;
  /** Harness condition, e.g. 'truncated', 'permission-denied', 'refused-unverifiable'. */
  harness?: string;
}

export interface Session {
  /** Adapter-qualified id. */
  id: string;
  adapter: string;
  /** The transcript file the session was read from (home shortened to ~). */
  file: string;
  title?: string;
  /** Working directory recorded on the session's lines (first seen). */
  cwd?: string;
  /** Git branches recorded on the session's lines, in order of first appearance. */
  branches: string[];
  /** Agent versions recorded on the session's lines, in order of first appearance. */
  versions: string[];
  /** Timestamps of the first and last event. */
  start?: string;
  end?: string;
  events: Event[];
}

/** What an adapter could and couldn't read in one file, for the coverage report. */
export interface ParseStats {
  lines: number;
  /** Lines that were not valid JSON records. */
  badLines: number[];
  /** Record types the adapter doesn't turn into events, with counts. */
  ignoredTypes: Record<string, number>;
  /** Records dropped as duplicates (repeated uuid, tool_use id or tool_result). */
  duplicates: number;
}

export interface ParseResult {
  sessions: Session[];
  stats: ParseStats;
}

export interface Adapter {
  name: string;
  /** Whether this adapter can read the given transcript file. */
  accepts(file: string): boolean;
  parse(file: string, opts: { redact: (s: string) => string }): ParseResult;
  /** The agent version this adapter's harness strings were taken from, if it has any. */
  harnessVersion?: string;
}
