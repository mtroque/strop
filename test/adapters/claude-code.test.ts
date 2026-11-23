import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { claudeCodeAdapter } from '../../src/adapters/claude-code/index.js';
import { normalizeTool, parseExitCode } from '../../src/adapters/claude-code/parse.js';
import type { Event, Session } from '../../src/adapters/types.js';
import { createRedactor } from '../../src/redact/index.js';
import { session, type SessionBuilder } from '../../fixtures/builders/transcript.js';

const dir = mkdtempSync(join(tmpdir(), 'strop-cc-test-'));
afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});
const redact = createRedactor({ home: '/home/alice' });

let n = 0;
function write(content: string): string {
  n += 1;
  const file = join(dir, `t${n}.jsonl`);
  writeFileSync(file, content);
  return file;
}

function parse(b: SessionBuilder) {
  return claudeCodeAdapter.parse(write(b.toJsonl()), { redact });
}

function only(sessions: Session[]): Session {
  expect(sessions).toHaveLength(1);
  const s = sessions[0];
  if (s === undefined) throw new Error('no session');
  return s;
}

const kinds = (events: Event[]) => events.map((e) => `${e.actor}:${e.kind}`);

describe('Claude Code adapter', () => {
  it('normalizes a conversation into events with seq and source lines', () => {
    const b = session({ name: 'a', cwd: '/work/app', branch: 'feat/x' })
      .user('run the tests')
      .shell('pnpm test', { exit: 1, out: 'FAIL a.test.ts' })
      .assistant('Tests fail.');
    const s = only(parse(b).sessions);
    expect(s.id).toBe(`claude-code:${b.id}`);
    expect(s.cwd).toBe('/work/app');
    expect(s.branches).toEqual(['feat/x']);
    expect(kinds(s.events)).toEqual([
      'user:text',
      'assistant:tool_call',
      'tool:tool_result',
      'assistant:text',
    ]);
    expect(s.events.map((e) => e.seq)).toEqual([1, 2, 3, 4]);
    expect(s.events.map((e) => e.source.line)).toEqual([1, 2, 3, 4]);
    const [, call, result] = s.events;
    expect(call).toMatchObject({ tool: 'shell', input: { command: 'pnpm test' } });
    expect(result).toMatchObject({ callId: call?.callId, isError: true, exitCode: 1 });
    expect(s.start).toBe('2026-01-05T10:00:00.000Z');
    expect(s.end).toBe('2026-01-05T10:00:21.000Z');
  });

  it('strips system-reminder blocks and drops user text that was only a reminder', () => {
    const b = session({ name: 'b' })
      .user('<system-reminder>be careful</system-reminder>')
      .user('fix it<system-reminder>\nnote\n</system-reminder>');
    const s = only(parse(b).sessions);
    expect(s.events.map((e) => e.output)).toEqual(['fix it']);
  });

  it('keeps sidechain records, marked', () => {
    const b = session({ name: 'c' })
      .user('go')
      .shell('ls', { out: 'a', sidechain: true })
      .assistant('done');
    const s = only(parse(b).sessions);
    expect(s.events.map((e) => e.sidechain === true)).toEqual([false, true, true, false]);
  });

  it('counts thinking blocks without turning them into events, and reads block-form results', () => {
    const b = session({ name: 'd' })
      .thinking('hmm')
      .tool('Grep', { pattern: 'TODO' }, { out: 'a.ts:1: TODO', asBlocks: true });
    const parsed = parse(b);
    expect(parsed.stats.ignoredTypes).toEqual({ 'thinking (block)': 1 });
    const s = only(parsed.sessions);
    expect(kinds(s.events)).toEqual(['assistant:tool_call', 'tool:tool_result']);
    expect(s.events[0]?.tool).toBe('search');
    expect(s.events[1]?.output).toBe('a.ts:1: TODO');
  });

  it('drops repeated uuids, tool_use ids and tool_results, and counts them', () => {
    const b = session({ name: 'e' }).shell('ls', { out: 'a' });
    const lines = b.toJsonl().trimEnd().split('\n');
    const [use, result] = lines;
    const sameUseNewUuid = JSON.stringify({
      ...(JSON.parse(use ?? '{}') as object),
      uuid: 'u-new',
    });
    const file = write([use, result, use, sameUseNewUuid, result].join('\n') + '\n');
    const parsed = claudeCodeAdapter.parse(file, { redact });
    expect(only(parsed.sessions).events).toHaveLength(2);
    expect(parsed.stats.duplicates).toBe(3);
  });

  it('counts unreadable lines and ignored record types without failing', () => {
    const b = session({ name: 'f' })
      .user('hi')
      .raw('{not json')
      .raw({ type: 'attachment', sessionId: 'x', attachment: { type: 'date' } })
      .raw({ type: 'file-history-snapshot', messageId: 'm' })
      .assistant('hello');
    const parsed = parse(b);
    expect(parsed.stats.badLines).toEqual([2]);
    expect(parsed.stats.ignoredTypes).toEqual({ attachment: 1, 'file-history-snapshot': 1 });
    const s = parsed.sessions.find((x) => x.id === `claude-code:${b.id}`);
    expect(s?.events.map((e) => e.source.line)).toEqual([1, 5]);
  });

  it('takes the title from ai-title, or from a summary when there is none', () => {
    const titled = only(parse(session({ name: 'g' }).user('x').aiTitle('Fix parser')).sessions);
    expect(titled.title).toBe('Fix parser');
    const summarized = only(parse(session({ name: 'h' }).user('x').summary('Parser fix')).sessions);
    expect(summarized.title).toBe('Parser fix');
  });

  it('marks slash-command echoes as system meta', () => {
    const s = only(
      parse(session({ name: 'i' }).user('<command-name>/clear</command-name>').user('real'))
        .sessions,
    );
    expect(kinds(s.events)).toEqual(['system:meta', 'user:text']);
  });

  it('redacts inputs, outputs and the cwd', () => {
    const s = only(
      parse(
        session({ name: 'j', cwd: '/home/alice/app' }).shell('API_KEY=abc ./deploy', {
          out: 'token ghp_AbCdEf0123456789AbCdEf0123456789abcd',
        }),
      ).sessions,
    );
    expect(s.cwd).toBe('~/app');
    expect(s.events[0]?.input).toEqual({ command: 'API_KEY=[REDACTED:env-secret] ./deploy' });
    expect(s.events[1]?.output).toBe('token [REDACTED:github-token]');
  });

  it('reads headless stream-json output', () => {
    const sid = '11111111-2222-4333-8444-555555555555';
    const recs = [
      { type: 'system', subtype: 'init', cwd: '/work/app', session_id: sid, tools: [] },
      {
        type: 'assistant',
        session_id: sid,
        parent_tool_use_id: null,
        message: {
          id: 'm1',
          role: 'assistant',
          content: [{ type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'pnpm test' } }],
        },
      },
      {
        type: 'user',
        session_id: sid,
        parent_tool_use_id: null,
        message: {
          role: 'user',
          content: [
            {
              type: 'tool_result',
              tool_use_id: 't1',
              content: 'Exit code 2\nboom',
              is_error: true,
            },
          ],
        },
      },
      {
        type: 'assistant',
        session_id: sid,
        parent_tool_use_id: 't0',
        message: { id: 'm2', role: 'assistant', content: [{ type: 'text', text: 'sub' }] },
      },
      { type: 'result', subtype: 'success', session_id: sid, result: 'done' },
    ];
    const file = write(recs.map((r) => JSON.stringify(r)).join('\n') + '\n');
    expect(claudeCodeAdapter.accepts(file)).toBe(true);
    const parsed = claudeCodeAdapter.parse(file, { redact });
    const s = only(parsed.sessions);
    expect(s.id).toBe(`claude-code:${sid}`);
    expect(s.cwd).toBe('/work/app');
    expect(s.events[1]).toMatchObject({ isError: true, exitCode: 2 });
    expect(s.events[2]?.sidechain).toBe(true);
    expect(parsed.stats.ignoredTypes).toEqual({ 'system:init': 1, result: 1 });
  });

  it('accepts Claude Code transcripts only', () => {
    expect(claudeCodeAdapter.accepts(write(session({ name: 'k' }).user('x').toJsonl()))).toBe(true);
    expect(claudeCodeAdapter.accepts(write('{"level":"info","msg":"hello"}\n'))).toBe(false);
    expect(claudeCodeAdapter.accepts(write('not json at all\n'))).toBe(false);
  });

  it('parses exit codes and normalizes tool names', () => {
    expect(parseExitCode('Exit code 127\nnot found')).toBe(127);
    expect(parseExitCode('Error: Exit code 3')).toBe(3);
    expect(parseExitCode('all good, Exit code 1 later')).toBeUndefined();
    expect(normalizeTool('Bash')).toBe('shell');
    expect(normalizeTool('MultiEdit')).toBe('edit');
    expect(normalizeTool('mcp__x__Do')).toBe('mcp__x__do');
  });
});
