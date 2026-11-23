/**
 * The adapter boundary (PLAN.md §2, Inputs). Every agent adapter turns its own transcript
 * format into this normalized event stream, so detectors never see a raw format.
 */
export interface Event {
  /** Adapter-qualified id, e.g. "claude-code:<uuid>". */
  session: string;
  /** Order within the session. */
  seq: number;
  /** Where the event came from, for evidence pointers. */
  source: { file: string; line: number };
  ts?: string;
  actor: 'user' | 'assistant' | 'tool' | 'system';
  kind: 'text' | 'tool_call' | 'tool_result' | 'meta';
  /** Normalized tool name: 'shell' | 'read' | 'write' | 'edit' | ... */
  tool?: string;
  /** Pairs a tool_call with its tool_result. */
  callId?: string;
  /** Tool input, e.g. { command } for shell. */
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
  /** The transcript file the session was read from. */
  file: string;
  events: Event[];
}

export interface Adapter {
  name: string;
  /** Whether this adapter can read the given transcript file. */
  accepts(file: string): boolean;
  parse(file: string): Promise<Session[]>;
}
