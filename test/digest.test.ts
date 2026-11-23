import { describe, expect, it } from 'vitest';
import type { Event, Session } from '../src/adapters/types.js';
import { describeCall, formatDigest } from '../src/digest/index.js';

function ev(seq: number, e: Partial<Event>): Event {
  return { session: 's', seq, source: { file: 'f', line: seq }, actor: 'user', kind: 'text', ...e };
}

const s: Session = {
  id: 'claude-code:abc',
  adapter: 'claude-code',
  file: '~/t.jsonl',
  title: 'Fix the parser',
  cwd: '/work/app',
  branches: ['main', 'fix/x'],
  versions: ['2.1.330'],
  start: '2026-01-05T10:00:00.000Z',
  end: '2026-01-05T10:03:00.000Z',
  events: [
    ev(1, { output: 'run the tests\nplease' }),
    ev(2, {
      actor: 'assistant',
      kind: 'tool_call',
      tool: 'shell',
      callId: 'c1',
      input: { command: 'pnpm test' },
    }),
    ev(3, {
      actor: 'tool',
      kind: 'tool_result',
      callId: 'c1',
      isError: true,
      exitCode: 1,
      output: 'Exit code 1\nl1\nl2\nl3\nl4\nl5\nl6',
    }),
    ev(4, {
      actor: 'assistant',
      kind: 'tool_call',
      tool: 'read',
      callId: 'c2',
      input: { file_path: 'a.ts' },
      sidechain: true,
    }),
    ev(5, {
      actor: 'tool',
      kind: 'tool_result',
      callId: 'c2',
      output: 'x'.repeat(500),
      sidechain: true,
    }),
    ev(6, {
      actor: 'assistant',
      kind: 'tool_call',
      tool: 'shell',
      callId: 'c3',
      input: { command: 'true' },
    }),
    ev(7, { actor: 'tool', kind: 'tool_result', callId: 'c3', output: '' }),
    ev(8, { actor: 'assistant', output: 'All tests pass.' }),
  ],
};

describe('digest', () => {
  const text = formatDigest(s, { width: 80 });
  const lines = text.split('\n');

  it('prints a header with the session facts', () => {
    expect(lines.slice(0, 6)).toEqual([
      'session  claude-code:abc',
      'title    Fix the parser',
      'file     ~/t.jsonl',
      'cwd      /work/app    branch main → fix/x',
      'time     2026-01-05 10:00:00 UTC → 2026-01-05 10:03:00 UTC (3m)',
      'events   8: 1 user, 1 assistant, 3 tool calls (1 failed), 2 in subagents',
    ]);
  });

  it('prints each call with its result under it, and failures with more output', () => {
    expect(text).toContain('#1 L1 user      run the tests ⏎ please');
    expect(text).toContain('#2 L2 shell     pnpm test');
    expect(text).toContain('✗ exit 1 [uncategorized]  l1');
    expect(text).toContain('l4');
    expect(text).not.toContain('l5');
    expect(text).toContain('… 2 more lines');
    expect(text).toContain('#4 L4 ↳ read      a.ts');
    expect(text).toContain('✓ (no output)');
    expect(text).not.toMatch(/^#3 /m);
  });

  it('clips lines to the width unless full', () => {
    expect(Math.max(...lines.map((l) => l.length))).toBeLessThanOrEqual(80);
    expect(formatDigest(s, { full: true })).toContain('x'.repeat(500));
    expect(formatDigest(s, { full: true })).toContain('l6');
  });

  it('describes calls by their main input', () => {
    expect(describeCall(ev(1, { tool: 'search', input: { pattern: 'TODO', path: 'src' } }))).toBe(
      'TODO in src',
    );
    expect(describeCall(ev(1, { tool: 'x', input: { a: 1 } }))).toBe('{"a":1}');
  });
});
