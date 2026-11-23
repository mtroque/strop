import { describe, expect, it } from 'vitest';
import { projectDirName, seededUuid, session } from '../../fixtures/builders/transcript.js';

type Rec = Record<string, unknown> & {
  type: string;
  message?: { role: string; content: unknown };
};

function records(jsonl: string): Rec[] {
  return jsonl
    .trimEnd()
    .split('\n')
    .map((l) => JSON.parse(l) as Rec);
}

function at(recs: Rec[], i: number): Rec {
  const r = recs[i];
  if (r === undefined) throw new Error(`no record at index ${i}`);
  return r;
}

function blocks(r: Rec): Record<string, unknown>[] {
  const c = r.message?.content;
  return Array.isArray(c) ? (c as Record<string, unknown>[]) : [];
}

describe('transcript builder', () => {
  const build = () =>
    session({ name: 's1', cwd: '/work/app', branch: 'feat/x' })
      .user('run the tests', { mark: 'ask' })
      .shell('pnpm test', { exit: 1, out: 'FAIL test/a.test.ts', mark: 'fail' })
      .shell('pnpm lint', { mark: 'ok' })
      .assistant('All tests pass.', { mark: 'final' });

  it('emits one JSON record per line with the Claude Code envelope', () => {
    const recs = records(build().toJsonl());
    expect(recs).toHaveLength(6);
    for (const r of recs) {
      expect(r).toMatchObject({
        isSidechain: false,
        cwd: '/work/app',
        gitBranch: 'feat/x',
        sessionId: build().id,
      });
      expect(typeof r['uuid']).toBe('string');
      expect(typeof r['timestamp']).toBe('string');
    }
  });

  it('chains parentUuid through the records', () => {
    const recs = records(build().toJsonl());
    expect(recs[0]?.['parentUuid']).toBeNull();
    for (let i = 1; i < recs.length; i++) {
      expect(recs[i]?.['parentUuid']).toBe(recs[i - 1]?.['uuid']);
    }
  });

  it('pairs tool_use with tool_result and reports a failing exit like Claude Code', () => {
    const recs = records(build().toJsonl());
    const use = blocks(at(recs, 1))[0];
    const result = blocks(at(recs, 2))[0];
    expect(use).toMatchObject({ type: 'tool_use', name: 'Bash', input: { command: 'pnpm test' } });
    expect(result).toMatchObject({
      type: 'tool_result',
      tool_use_id: use?.['id'],
      is_error: true,
      content: 'Exit code 1\nFAIL test/a.test.ts',
    });
    const okResult = blocks(at(recs, 4))[0];
    expect(okResult).not.toHaveProperty('is_error');
  });

  it('records marks at the right lines', () => {
    const b = build();
    expect(b.marks.get('ask')).toEqual({ session: 's1', line: 1 });
    expect(b.marks.get('fail')).toEqual({ session: 's1', line: 2, resultLine: 3 });
    expect(b.marks.get('ok')).toEqual({ session: 's1', line: 4, resultLine: 5 });
    expect(b.marks.get('final')).toEqual({ session: 's1', line: 6 });
  });

  it('rejects a duplicate mark', () => {
    expect(() => session({ name: 's' }).user('a', { mark: 'm' }).user('b', { mark: 'm' })).toThrow(
      /duplicate mark/,
    );
  });

  it('is deterministic', () => {
    expect(build().toJsonl()).toBe(build().toJsonl());
    expect(session({ name: 'other' }).id).not.toBe(build().id);
  });

  it('advances timestamps by the step', () => {
    const recs = records(
      session({ name: 's', start: '2026-01-01T00:00:00.000Z', stepSeconds: 10 })
        .user('a')
        .user('b')
        .toJsonl(),
    );
    expect(recs.map((r) => r['timestamp'])).toEqual([
      '2026-01-01T00:00:00.000Z',
      '2026-01-01T00:00:10.000Z',
    ]);
  });

  it('line-numbers Read results', () => {
    const recs = records(session({ name: 's' }).read('a.md', 'one\ntwo').toJsonl());
    expect(blocks(at(recs, 1))[0]?.['content']).toBe('     1\tone\n     2\ttwo');
  });

  it('derives UUID-shaped ids and Claude Code project dir names', () => {
    expect(seededUuid('x')).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
    expect(projectDirName('/work/my.app')).toBe('-work-my-app');
  });
});
