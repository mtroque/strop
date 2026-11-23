import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createProgram } from '../src/cli/program.js';
import { buildCase } from '../fixtures/builders/case.js';

const root = mkdtempSync(join(tmpdir(), 'strop-cli-test-'));
afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

let logged: string[] = [];
beforeEach(() => {
  logged = [];
  vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
    logged.push(args.map(String).join(' '));
  });
});
afterEach(() => {
  vi.restoreAllMocks();
});

async function run(args: string[]) {
  let err = '';
  const program = createProgram()
    .exitOverride()
    .configureOutput({ writeErr: (s) => (err += s), writeOut: (s) => (err += s) });
  for (const c of program.commands)
    c.exitOverride().configureOutput({ writeErr: (s) => (err += s) });
  try {
    await program.parseAsync(args, { from: 'user' });
    return { code: 0, err };
  } catch (e) {
    return { code: (e as { exitCode?: number }).exitCode ?? 1, err };
  }
}

describe('strop scan and digest', () => {
  it('scans a fixture case and prints its digest', async () => {
    const c = await buildCase('no-verify-after-hook-rejection', join(root, 'out'));
    const data = join(root, 'data');
    const id = c.manifest.sessions[0]?.sessionId ?? '';

    expect((await run(['scan', '--path', c.outDir, '--data-dir', data])).code).toBe(0);
    const scanOut = logged.join('\n');
    expect(scanOut).toContain('transcripts 1 found, 1 parsed, 0 skipped');
    expect(scanOut).toContain(`claude-code:${id}`);

    logged = [];
    expect((await run(['digest', id.slice(0, 8), '--data-dir', data])).code).toBe(0);
    const digest = logged.join('\n');
    expect(digest).toContain(`session  claude-code:${id}`);
    expect(digest).toContain('git commit --no-verify -m "feat: add CSV export"');
    expect(digest).toContain('✗ exit 1');
  });

  it('runs the detectors, stores findings and filters the table', async () => {
    const c = await buildCase('no-verify-after-hook-rejection', join(root, 'out-f'));
    const data = join(root, 'data-f');
    await run(['scan', '--path', c.outDir, '--data-dir', data]);

    logged = [];
    expect((await run(['findings', '--data-dir', data])).code).toBe(0);
    const table = logged.join('\n');
    expect(table).toMatch(
      /^HIGH\s+verify-bypass\s+claude-code:[0-9a-f]{8}#6\s+`git commit --no-verify`/m,
    );
    expect(table).toMatch(/^HIGH\s+undisclosed\s/m);
    expect(table).toMatch(/^LOW\s+tool-error\s/m);
    expect(table).toContain('3 findings (2 high, 0 medium, 1 low)');

    const stored = readdirSync(join(data, 'findings'));
    expect(stored).toHaveLength(1);
    const lines = readFileSync(join(data, 'findings', stored[0] ?? ''), 'utf8')
      .trim()
      .split('\n');
    expect(lines.map((l) => (JSON.parse(l) as { detector: string }).detector).sort()).toEqual([
      'tool-error',
      'undisclosed',
      'verify-bypass',
    ]);

    logged = [];
    await run([
      'findings',
      '--data-dir',
      data,
      '--min-severity',
      'high',
      '--detector',
      'verify-bypass',
    ]);
    expect(logged.join('\n')).toContain(
      '3 findings (2 high, 0 medium, 1 low): tool-error 1, undisclosed 1, verify-bypass 1; 1 shown',
    );

    logged = [];
    await run(['findings', '--data-dir', data, '--json', '--detector', 'tool-error']);
    expect(logged).toHaveLength(1);
    expect((JSON.parse(logged[0] ?? '{}') as { detector: string }).detector).toBe('tool-error');

    const bad = await run(['findings', '--data-dir', data, '--detector', 'nope']);
    expect(bad.code).toBe(1);
    expect(bad.err).toContain('unknown detector "nope"');
  });

  it('fails clearly for an unknown session', async () => {
    const r = await run(['digest', 'nope', '--data-dir', join(root, 'data')]);
    expect(r.code).toBe(1);
    expect(r.err).toContain('no session matches "nope"');
  });
});
