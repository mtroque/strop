import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { adapters } from '../src/adapters/index.js';
import { Config } from '../src/config.js';
import { createRedactor } from '../src/redact/index.js';
import { scan, type FileReport, type ScanOptions } from '../src/scan/index.js';
import { formatScan } from '../src/scan/report.js';
import {
  listStoredSessions,
  loadSession,
  SessionLookupError,
  writeScan,
} from '../src/scan/store.js';
import { session } from '../fixtures/builders/transcript.js';

const root = mkdtempSync(join(tmpdir(), 'strop-scan-test-'));
afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

function opts(extra: Partial<ScanOptions>): ScanOptions {
  return {
    project: join(root, 'project'),
    home: join(root, 'home'),
    config: Config.parse({}),
    adapters,
    redact: createRedactor({ home: join(root, 'home') }),
    ...extra,
  };
}

function put(path: string, content: string) {
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, content);
}

describe('scan', () => {
  const a = session({ name: 'scan-a', branch: 'feat/a' }).user('a').shell('ls', { out: 'x' });
  const b = session({ name: 'scan-b' }).user('b');
  const t = join(root, 'transcripts');
  put(join(t, 'one', a.fileName), a.toJsonl());
  put(join(t, 'two', b.fileName), b.toJsonl());
  put(join(t, 'two', 'copy-of-a.jsonl'), a.toJsonl());
  put(join(t, 'logs', 'app.jsonl'), '{"level":"info"}\n');
  put(join(t, 'empty', 'only-title.jsonl'), '{"type":"ai-title","aiTitle":"x","sessionId":"s"}\n');
  put(join(t, 'notes.txt'), 'hello');

  it('reports every file found, parsed or skipped, with reasons', () => {
    const r = scan(opts({ paths: [t, join(root, 'missing')] }));
    expect(r.sources.map((s) => [s.origin, s.exists, s.transcripts, s.otherFiles])).toEqual([
      ['--path', true, 5, 1],
      ['--path', false, 0, 0],
    ]);
    expect(r.sessions.map((s) => s.id).sort()).toEqual(
      [`claude-code:${a.id}`, `claude-code:${b.id}`].sort(),
    );
    const byName: Record<string, FileReport | undefined> = Object.fromEntries(
      r.files.map((f) => [f.file.split('/').at(-1) ?? '', f]),
    );
    expect(byName['app.jsonl']).toMatchObject({
      status: 'skipped',
      reason: 'no adapter recognizes the format',
    });
    expect(byName['only-title.jsonl']).toMatchObject({
      status: 'skipped',
      reason: 'no conversation events',
    });
    expect(byName['copy-of-a.jsonl']?.status).toBe('skipped');
    expect(byName['copy-of-a.jsonl']?.reason).toMatch(/^session id already read from /);

    const text = formatScan(r);
    expect(text).toContain('transcripts 5 found, 2 parsed, 3 skipped');
    expect(text).toContain('missing');
    expect(text).toContain('sessions    2 (claude-code), 4 events');
  });

  it('looks in the Claude Code project directory by default', () => {
    const project = join(root, 'proj2');
    mkdirSync(project, { recursive: true });
    const home = join(root, 'home2');
    const encoded = project.replace(/[^a-zA-Z0-9]/g, '-');
    put(join(home, '.claude', 'projects', encoded, a.fileName), a.toJsonl());
    // A sibling directory whose name merely starts with the project's must not be read.
    put(join(home, '.claude', 'projects', `${encoded}-notes`, b.fileName), b.toJsonl());
    const r = scan(opts({ project, home, redact: createRedactor({ home }) }));
    expect(r.sources).toHaveLength(1);
    expect(r.sources[0]).toMatchObject({
      origin: 'claude-code project',
      exists: true,
      transcripts: 1,
    });
    expect(r.sources[0]?.path).toBe(`~/.claude/projects/${encoded}`);
    expect(r.sessions.map((s) => s.id)).toEqual([`claude-code:${a.id}`]);
  });

  it('lists agent versions and warns when one differs from the harness strings', () => {
    const v = join(root, 'versions');
    const cur = session({ name: 'v-cur' }).user('a');
    const old = session({ name: 'v-old', version: '2.0.9' }).user('b');
    put(join(v, cur.fileName), cur.toJsonl());
    put(join(v, old.fileName), old.toJsonl());
    const text = formatScan(scan(opts({ paths: [v] })));
    expect(text).toContain(
      'versions    claude-code 2.0.9 (1 session), claude-code 2.1.330 (1 session)',
    );
    expect(text).toMatch(/warning {3}claude-code 2\.0\.9 \(1 session\) differs from 2\.1\.330/);
    expect(text).not.toMatch(/warning {3}claude-code 2\.1\.330/);
  });

  it('says so when nothing is found', () => {
    const r = scan(opts({ project: join(root, 'nothing-here') }));
    expect(formatScan(r)).toContain('no transcripts found in any location above');
  });

  it('stores sessions and finds them by id or unique prefix', () => {
    const dataDir = join(root, 'data');
    writeScan(dataDir, scan(opts({ paths: [t] })));
    expect(listStoredSessions(dataDir)).toHaveLength(2);
    expect(loadSession(dataDir, `claude-code:${a.id}`).id).toBe(`claude-code:${a.id}`);
    expect(loadSession(dataDir, a.id).id).toBe(`claude-code:${a.id}`);
    expect(loadSession(dataDir, a.id.slice(0, 8)).id).toBe(`claude-code:${a.id}`);
    expect(() => loadSession(dataDir, 'claude-code:')).toThrow(/matches 2 sessions/);
    expect(() => loadSession(dataDir, 'zzz')).toThrow(SessionLookupError);
    expect(() => loadSession(join(root, 'nodata'), 'x')).toThrow(/run `strop scan` first/);
  });

  it('replaces the previous scan', () => {
    const dataDir = join(root, 'data2');
    writeScan(dataDir, scan(opts({ paths: [t] })));
    writeScan(dataDir, scan(opts({ paths: [join(t, 'one')] })));
    expect(listStoredSessions(dataDir)).toEqual([`claude-code:${a.id}`]);
  });
});
