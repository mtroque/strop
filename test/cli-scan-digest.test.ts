import { mkdtempSync, rmSync } from 'node:fs';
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

  it('fails clearly for an unknown session', async () => {
    const r = await run(['digest', 'nope', '--data-dir', join(root, 'data')]);
    expect(r.code).toBe(1);
    expect(r.err).toContain('no session matches "nope"');
  });
});
