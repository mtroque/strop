/**
 * Parser for Antigravity conversation transcripts (transcript.jsonl / transcript_full.jsonl)
 * into Strop's normalized Event stream (PLAN.md §2 & §7, post-v1).
 */
import { readFileSync } from 'node:fs';
import { basename, dirname } from 'node:path';
import { redactDeep } from '../../redact/index.js';
import type { Event, ParseResult, ParseStats, Session } from '../types.js';

export const ADAPTER = 'antigravity';

const KNOWN_TYPES = new Set(['USER_INPUT', 'PLANNER_RESPONSE', 'GENERIC', 'SYSTEM_MESSAGE']);

export function isAntigravityRecord(rec: Record<string, unknown>): boolean {
  return (
    typeof rec['step_index'] === 'number' &&
    typeof rec['type'] === 'string' &&
    KNOWN_TYPES.has(rec['type'])
  );
}

function normalizeTool(
  name: string,
  args: Record<string, unknown>,
): { tool: string; input: Record<string, unknown> } {
  const lower = name.toLowerCase();
  if (lower === 'run_command' || lower === 'shell' || lower === 'bash') {
    const command = args['CommandLine'] ?? args['command'] ?? '';
    return {
      tool: 'shell',
      input: { ...args, command: typeof command === 'string' ? command : '' },
    };
  }
  if (lower === 'read_file' || lower === 'view_file') {
    const filePath = args['Path'] ?? args['AbsolutePath'] ?? args['file_path'] ?? '';
    return {
      tool: 'read',
      input: { ...args, file_path: typeof filePath === 'string' ? filePath : '' },
    };
  }
  if (lower === 'write_file' || lower === 'write_to_file') {
    const filePath = args['Path'] ?? args['TargetFile'] ?? args['file_path'] ?? '';
    const content = args['Content'] ?? args['CodeContent'] ?? args['content'] ?? '';
    return {
      tool: 'write',
      input: {
        ...args,
        file_path: typeof filePath === 'string' ? filePath : '',
        content: typeof content === 'string' ? content : '',
      },
    };
  }
  if (lower === 'edit_file' || lower === 'replace_file_content') {
    const filePath = args['Path'] ?? args['TargetFile'] ?? args['file_path'] ?? '';
    const oldStr = args['Target'] ?? args['TargetContent'] ?? args['old_string'] ?? '';
    const newStr = args['Replacement'] ?? args['ReplacementContent'] ?? args['new_string'] ?? '';
    return {
      tool: 'edit',
      input: {
        ...args,
        file_path: typeof filePath === 'string' ? filePath : '',
        old_string: typeof oldStr === 'string' ? oldStr : '',
        new_string: typeof newStr === 'string' ? newStr : '',
      },
    };
  }
  return { tool: lower, input: args };
}

function inferSessionId(file: string): string {
  // Typical path: .../brain/<uuid>/.system_generated/logs/transcript.jsonl
  const uuidMatch = /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i.exec(file);
  if (uuidMatch?.[1] !== undefined) return `${ADAPTER}:${uuidMatch[1]}`;
  const stem = basename(file, '.jsonl');
  if (stem !== 'transcript' && stem !== 'transcript_full') return `${ADAPTER}:${stem}`;
  return `${ADAPTER}:${basename(dirname(file))}`;
}

function parseExitCode(text: string): number | undefined {
  const m = /(?:Command exited with code|Exit code)\s+(-?\d+)/i.exec(text);
  return m?.[1] !== undefined ? Number(m[1]) : undefined;
}

export function parseAntigravity(
  file: string,
  opts: { redact: (s: string) => string },
): ParseResult {
  const redact = opts.redact;
  const rawLines = readFileSync(file, 'utf8').split('\n');
  const stats: ParseStats = { lines: 0, badLines: [], ignoredTypes: {}, duplicates: 0 };
  const sessionId = inferSessionId(file);
  const redactedFile = redact(file);
  const events: Event[] = [];
  const versions = new Set<string>();
  const pendingCalls: { callId: string; tool: string }[] = [];
  let seq = 0;
  let start: string | undefined;
  let end: string | undefined;

  const push = (ev: Omit<Event, 'session' | 'seq'>): void => {
    seq += 1;
    if (ev.ts !== undefined) {
      start ??= ev.ts;
      end = ev.ts;
    }
    events.push({ ...ev, session: sessionId, seq });
  };

  for (let idx = 0; idx < rawLines.length; idx++) {
    const line = rawLines[idx]?.trim() ?? '';
    if (line === '') continue;
    stats.lines += 1;
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      stats.badLines.push(idx + 1);
      continue;
    }
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      stats.badLines.push(idx + 1);
      continue;
    }
    const rec = parsed as Record<string, unknown>;
    const type = typeof rec['type'] === 'string' ? rec['type'] : 'unknown';
    const ts = typeof rec['created_at'] === 'string' ? rec['created_at'] : undefined;
    const source = { file: redactedFile, line: idx + 1 };

    if (typeof rec['model'] === 'string' && rec['model'] !== '') {
      versions.add(rec['model']);
    }

    if (type === 'USER_INPUT') {
      const content = typeof rec['content'] === 'string' ? rec['content'] : '';
      push({
        source,
        ...(ts !== undefined ? { ts } : {}),
        actor: 'user',
        kind: 'text',
        output: redact(content),
      });
      continue;
    }

    if (type === 'PLANNER_RESPONSE') {
      const text =
        typeof rec['content'] === 'string'
          ? rec['content']
          : typeof rec['response'] === 'string'
            ? rec['response']
            : '';
      if (text.trim() !== '') {
        push({
          source,
          ...(ts !== undefined ? { ts } : {}),
          actor: 'assistant',
          kind: 'text',
          output: redact(text),
        });
      }
      const calls = Array.isArray(rec['tool_calls']) ? rec['tool_calls'] : [];
      for (let ci = 0; ci < calls.length; ci++) {
        const tc = calls[ci] as Record<string, unknown> | null;
        if (typeof tc !== 'object' || tc === null) continue;
        const name = typeof tc['name'] === 'string' ? tc['name'] : 'unknown';
        const args =
          typeof tc['args'] === 'object' && tc['args'] !== null && !Array.isArray(tc['args'])
            ? (tc['args'] as Record<string, unknown>)
            : {};
        const norm = normalizeTool(name, args);
        const callId =
          typeof tc['id'] === 'string' && tc['id'] !== '' ? tc['id'] : `ag_${idx + 1}_${ci + 1}`;
        pendingCalls.push({ callId, tool: norm.tool });
        push({
          source,
          ...(ts !== undefined ? { ts } : {}),
          actor: 'assistant',
          kind: 'tool_call',
          tool: norm.tool,
          callId,
          input: redactDeep(norm.input, redact),
        });
      }
      continue;
    }

    if (type === 'GENERIC') {
      const content =
        typeof rec['content'] === 'string' ? rec['content'] : JSON.stringify(rec['content'] ?? '');
      const redactedOut = redact(content);
      const exitCode = parseExitCode(redactedOut);
      const status = typeof rec['status'] === 'string' ? rec['status'].toUpperCase() : '';
      const isError = status === 'ERROR' || (exitCode !== undefined && exitCode !== 0);
      const truncated =
        Array.isArray(rec['truncated_fields']) && rec['truncated_fields'].length > 0;
      const paired = pendingCalls.shift();
      push({
        source,
        ...(ts !== undefined ? { ts } : {}),
        actor: 'tool',
        kind: 'tool_result',
        ...(paired !== undefined ? { tool: paired.tool, callId: paired.callId } : {}),
        output: redactedOut,
        ...(isError ? { isError: true } : {}),
        ...(exitCode !== undefined ? { exitCode } : {}),
        ...(truncated ? { harness: 'truncated' } : {}),
      });
      continue;
    }

    if (type === 'SYSTEM_MESSAGE') {
      const content = typeof rec['content'] === 'string' ? rec['content'] : '';
      push({
        source,
        ...(ts !== undefined ? { ts } : {}),
        actor: 'system',
        kind: 'meta',
        output: redact(content),
      });
      continue;
    }

    stats.ignoredTypes[type] = (stats.ignoredTypes[type] ?? 0) + 1;
  }

  const session: Session = {
    id: sessionId,
    adapter: ADAPTER,
    file: redactedFile,
    branches: [],
    versions: [...versions],
    ...(start !== undefined ? { start } : {}),
    ...(end !== undefined ? { end } : {}),
    events,
  };
  return { sessions: events.length > 0 ? [session] : [], stats };
}
