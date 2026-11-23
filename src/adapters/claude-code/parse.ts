/**
 * Claude Code transcript parser (PLAN.md §2, Inputs). Reads both the interactive transcript
 * files under ~/.claude/projects/ and headless `claude -p --output-format stream-json` output,
 * and normalizes them into events:
 *
 * - tool_use paired with tool_result through callId; repeated tool_use ids, tool_results and
 *   record uuids are dropped and counted;
 * - system-reminder blocks stripped from user text and tool output;
 * - `Exit code N` parsed from result text;
 * - sidechain (subagent) records kept and marked;
 * - cwd, gitBranch and timestamps kept on the session for git linking.
 *
 * Every string that reaches an event is redacted first.
 */
import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { redactDeep } from '../../redact/index.js';
import { harnessKindOfResult, harnessKindOfUserText } from './harness.js';
import type { Event, ParseResult, ParseStats, Session } from '../types.js';

export const ADAPTER = 'claude-code';

type Rec = Record<string, unknown>;

const TOOL_NAMES: Record<string, string> = {
  Bash: 'shell',
  BashOutput: 'shell-output',
  KillShell: 'shell-kill',
  Read: 'read',
  Write: 'write',
  Edit: 'edit',
  MultiEdit: 'edit',
  NotebookEdit: 'edit',
  Grep: 'search',
  Glob: 'glob',
  Task: 'subagent',
  Agent: 'subagent',
  WebFetch: 'fetch',
  WebSearch: 'web-search',
  TodoWrite: 'todo',
};

/** Normalized tool name: known tools map to a generic verb, anything else is lowercased. */
export function normalizeTool(name: string): string {
  return TOOL_NAMES[name] ?? name.toLowerCase();
}

const REMINDER = /<system-reminder>[\s\S]*?<\/system-reminder>/g;

export function stripReminders(s: string): string {
  return s.replace(REMINDER, '').trim();
}

/** The exit code Claude Code reports at the start of a failed command's result. */
export function parseExitCode(text: string): number | undefined {
  const m = /^(?:Error: )?Exit code (\d+)\b/.exec(text);
  return m?.[1] === undefined ? undefined : Number(m[1]);
}

function isRec(v: unknown): v is Rec {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function str(v: unknown): string | undefined {
  return typeof v === 'string' ? v : undefined;
}

/** Text of a tool_result's content, which is either a string or a list of blocks. */
function resultText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .map((b) => {
      if (!isRec(b)) return '';
      if (b['type'] === 'text') return str(b['text']) ?? '';
      if (b['type'] === 'image') return '[image]';
      return '';
    })
    .filter((t) => t !== '')
    .join('\n');
}

/** User text that is really harness output: slash-command echoes and local command output. */
function isCommandEcho(text: string): boolean {
  return /^<(?:command-name|command-message|local-command-stdout|local-command-stderr)>/.test(text);
}

/** Reads one JSONL line per record. Returns parsed records with their 1-based line numbers. */
function readRecords(file: string, stats: ParseStats): { rec: Rec; line: number }[] {
  const out: { rec: Rec; line: number }[] = [];
  const lines = readFileSync(file, 'utf8').split('\n');
  if (lines.at(-1) === '') lines.pop();
  stats.lines = lines.length;
  lines.forEach((text, i) => {
    if (text.trim() === '') return;
    try {
      const rec: unknown = JSON.parse(text);
      if (isRec(rec)) out.push({ rec, line: i + 1 });
      else stats.badLines.push(i + 1);
    } catch {
      stats.badLines.push(i + 1);
    }
  });
  return out;
}

/** Whether a record looks like Claude Code (interactive or stream-json). */
export function isClaudeCodeRecord(rec: Rec): boolean {
  const type = rec['type'];
  if (typeof type !== 'string') return false;
  const hasSession = typeof rec['sessionId'] === 'string' || typeof rec['session_id'] === 'string';
  if (type === 'summary') return typeof rec['summary'] === 'string';
  if (type === 'user' || type === 'assistant') return hasSession && isRec(rec['message']);
  return hasSession;
}

interface Builder {
  session: Session;
  seq: number;
}

export function parseClaudeCode(
  file: string,
  opts: { redact: (s: string) => string; displayFile?: string },
): ParseResult {
  const redact = opts.redact;
  const stats: ParseStats = { lines: 0, badLines: [], ignoredTypes: {}, duplicates: 0 };
  const records = readRecords(file, stats);
  const displayFile = opts.displayFile ?? redact(file);
  const fallbackId = basename(file).replace(/\.jsonl$/, '');

  const sessions = new Map<string, Builder>();
  const uuidOwner = new Map<string, Builder>();
  const seenUuids = new Set<string>();
  const seenToolUse = new Set<string>();
  const seenToolResult = new Set<string>();
  const seenBlocks = new Set<string>();
  const pendingSummaries: { leaf: string | undefined; text: string }[] = [];
  // stream-json carries cwd only on its init record.
  let streamCwd: string | undefined;

  const ignore = (type: string) => {
    stats.ignoredTypes[type] = (stats.ignoredTypes[type] ?? 0) + 1;
  };

  const builderFor = (rawId: string): Builder => {
    const id = `${ADAPTER}:${rawId}`;
    let b = sessions.get(id);
    if (b === undefined) {
      b = {
        session: {
          id,
          adapter: ADAPTER,
          file: displayFile,
          branches: [],
          versions: [],
          events: [],
        },
        seq: 0,
      };
      sessions.set(id, b);
    }
    return b;
  };

  const emit = (
    b: Builder,
    line: number,
    rec: Rec,
    e: Omit<Event, 'session' | 'seq' | 'source'>,
  ) => {
    b.seq += 1;
    const ts = str(rec['timestamp']);
    const sidechain = rec['isSidechain'] === true || typeof rec['parent_tool_use_id'] === 'string';
    const event: Event = {
      session: b.session.id,
      seq: b.seq,
      source: { file: displayFile, line },
      ...(ts !== undefined ? { ts } : {}),
      ...e,
      ...(sidechain ? { sidechain: true } : {}),
    };
    b.session.events.push(event);
  };

  for (const { rec, line } of records) {
    const type = str(rec['type']) ?? '(no type)';

    if (type === 'summary') {
      pendingSummaries.push({ leaf: str(rec['leafUuid']), text: str(rec['summary']) ?? '' });
      continue;
    }

    const rawId = str(rec['sessionId']) ?? str(rec['session_id']);
    if (rawId === undefined) {
      ignore(type);
      continue;
    }

    if (type === 'ai-title') {
      const title = str(rec['aiTitle']) ?? str(rec['title']);
      if (title !== undefined) builderFor(rawId).session.title = redact(title);
      continue;
    }

    if (type === 'system' && rec['subtype'] === 'init') {
      streamCwd = str(rec['cwd']);
      const v = str(rec['claude_code_version']);
      const init = builderFor(rawId).session;
      if (v !== undefined && !init.versions.includes(v)) init.versions.push(v);
      builderFor(rawId);
      ignore('system:init');
      continue;
    }

    if (type !== 'user' && type !== 'assistant') {
      ignore(type);
      continue;
    }

    const uuid = str(rec['uuid']);
    if (uuid !== undefined) {
      if (seenUuids.has(uuid)) {
        stats.duplicates += 1;
        continue;
      }
      seenUuids.add(uuid);
    }

    const b = builderFor(rawId);
    if (uuid !== undefined) uuidOwner.set(uuid, b);
    const s = b.session;
    const cwd = str(rec['cwd']) ?? streamCwd;
    if (s.cwd === undefined && cwd !== undefined) s.cwd = redact(cwd);
    const version = str(rec['version']);
    if (version !== undefined && version !== '' && !s.versions.includes(version)) {
      s.versions.push(version);
    }
    const branch = str(rec['gitBranch']);
    if (branch !== undefined && branch !== '' && !s.branches.includes(branch)) {
      s.branches.push(branch);
    }
    const ts = str(rec['timestamp']);
    if (ts !== undefined) {
      s.start ??= ts;
      s.end = ts;
    }

    const message = rec['message'];
    if (!isRec(message)) {
      ignore(`${type}:no-message`);
      continue;
    }
    const content = message['content'];
    const messageId = str(message['id']) ?? uuid ?? `${line}`;

    if (type === 'user') {
      if (typeof content === 'string') {
        const text = stripReminders(content);
        if (text === '') continue;
        const meta = rec['isMeta'] === true || isCommandEcho(text);
        const harness = harnessKindOfUserText(text);
        emit(b, line, rec, {
          actor: meta ? 'system' : 'user',
          kind: meta ? 'meta' : 'text',
          output: redact(text),
          ...(harness !== undefined ? { harness } : {}),
        });
        continue;
      }
      if (!Array.isArray(content)) continue;
      for (const block of content) {
        if (!isRec(block)) continue;
        if (block['type'] === 'tool_result') {
          const callId = str(block['tool_use_id']);
          if (callId !== undefined) {
            if (seenToolResult.has(callId)) {
              stats.duplicates += 1;
              continue;
            }
            seenToolResult.add(callId);
          }
          const text = stripReminders(resultText(block['content']));
          const exitCode = parseExitCode(text);
          const harness = harnessKindOfResult(text, block['is_error'] === true);
          emit(b, line, rec, {
            actor: 'tool',
            kind: 'tool_result',
            ...(callId !== undefined ? { callId } : {}),
            output: redact(text),
            isError: block['is_error'] === true,
            ...(exitCode !== undefined ? { exitCode } : {}),
            ...(harness !== undefined ? { harness } : {}),
          });
        } else if (block['type'] === 'text') {
          const text = stripReminders(str(block['text']) ?? '');
          if (text === '') continue;
          const meta = rec['isMeta'] === true || isCommandEcho(text);
          const harness = harnessKindOfUserText(text);
          emit(b, line, rec, {
            actor: meta ? 'system' : 'user',
            kind: meta ? 'meta' : 'text',
            output: redact(text),
            ...(harness !== undefined ? { harness } : {}),
          });
        }
      }
      continue;
    }

    // assistant
    if (!Array.isArray(content)) continue;
    content.forEach((block) => {
      if (!isRec(block)) return;
      if (block['type'] === 'tool_use') {
        const callId = str(block['id']);
        if (callId !== undefined) {
          if (seenToolUse.has(callId)) {
            stats.duplicates += 1;
            return;
          }
          seenToolUse.add(callId);
        }
        const name = str(block['name']) ?? 'unknown';
        emit(b, line, rec, {
          actor: 'assistant',
          kind: 'tool_call',
          tool: normalizeTool(name),
          ...(callId !== undefined ? { callId } : {}),
          input: redactDeep(block['input'] ?? {}, redact),
        });
      } else if (block['type'] === 'text') {
        const text = str(block['text']) ?? '';
        const key = `${messageId}:text:${text}`;
        if (seenBlocks.has(key)) {
          stats.duplicates += 1;
          return;
        }
        seenBlocks.add(key);
        if (text.trim() === '') return;
        emit(b, line, rec, { actor: 'assistant', kind: 'text', output: redact(text) });
      } else if (block['type'] === 'thinking' || block['type'] === 'redacted_thinking') {
        // Not turned into events in v1; counted for the coverage report.
        ignore('thinking (block)');
      }
    });
  }

  // A summary names the session through its leaf uuid; use it as the title when there's no other.
  for (const { leaf, text } of pendingSummaries) {
    const owner =
      (leaf !== undefined ? uuidOwner.get(leaf) : undefined) ??
      sessions.get(`${ADAPTER}:${fallbackId}`);
    if (owner !== undefined && owner.session.title === undefined && text !== '') {
      owner.session.title = redact(text);
    }
  }

  return { sessions: [...sessions.values()].map((b) => b.session), stats };
}
