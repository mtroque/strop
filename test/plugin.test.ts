import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { installPlugin } from '../src/cli/plugin.js';
import { buildCase } from '../fixtures/builders/case.js';

const root = mkdtempSync(join(tmpdir(), 'strop-plugin-test-'));
afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

describe('M7 Claude Code plugin', () => {
  it('installs /strop command alone, or with SessionEnd hook idempotently', () => {
    const p1 = join(root, 'proj-cmd-only');
    mkdirSync(p1, { recursive: true });
    const r1 = installPlugin(p1);
    expect(existsSync(join(p1, r1.commandPath))).toBe(true);
    expect(existsSync(join(p1, '.claude/hooks/strop-session-end.mjs'))).toBe(false);
    expect(readFileSync(join(p1, r1.commandPath), 'utf8')).toContain('strop scan');

    const p2 = join(root, 'proj-with-hook');
    mkdirSync(p2, { recursive: true });
    const r2 = installPlugin(p2, { withSessionEnd: true });
    expect(existsSync(join(p2, r2.commandPath))).toBe(true);
    expect(existsSync(join(p2, '.claude/hooks/strop-session-end.mjs'))).toBe(true);
    const settings1 = readFileSync(join(p2, '.claude/settings.json'), 'utf8');
    expect(settings1).toContain('"SessionEnd"');
    expect(settings1).toContain('strop-session-end.mjs');

    // Installing again does not duplicate the SessionEnd hook entry.
    installPlugin(p2, { withSessionEnd: true });
    const settings2 = readFileSync(join(p2, '.claude/settings.json'), 'utf8');
    expect(settings2).toBe(settings1);
  });

  it('SessionEnd hook scans the ended session and warns on invalid input', async () => {
    const built = await buildCase('no-verify-after-hook-rejection', join(root, 'out-m7'));
    const transcript = join(built.outDir, built.manifest.sessions[0]?.file ?? '');
    const project = join(root, 'proj-run');
    mkdirSync(project, { recursive: true });
    installPlugin(project, { withSessionEnd: true });
    const hook = join(project, '.claude/hooks/strop-session-end.mjs');

    // Bad input warns without crashing silently (exit 1).
    const bad = spawnSync(process.execPath, [hook], { input: 'not json', encoding: 'utf8' });
    expect(bad.status).toBe(1);
    expect(bad.stderr).toContain('could not parse stdin JSON');

    // Missing transcript warns (exit 1).
    const missing = spawnSync(process.execPath, [hook], {
      input: JSON.stringify({ transcript_path: join(root, 'nope.jsonl'), cwd: project }),
      encoding: 'utf8',
    });
    expect(missing.status).toBe(1);
    expect(missing.stderr).toContain('transcript_path not found');

    // Valid SessionEnd payload runs `strop scan` via dist/cli.js (or local tsx binary before build).
    const cli = resolve(process.cwd(), 'dist/cli.js');
    const tsxBin = resolve(process.cwd(), 'node_modules/.bin/tsx');
    const stropCmd = existsSync(cli)
      ? `${process.execPath} ${cli}`
      : `${tsxBin} ${resolve(process.cwd(), 'src/cli.ts')}`;
    const ok = spawnSync(process.execPath, [hook], {
      input: JSON.stringify({
        session_id: built.manifest.sessions[0]?.sessionId,
        transcript_path: transcript,
        cwd: project,
      }),
      env: { ...process.env, STROP: stropCmd },
      encoding: 'utf8',
    });
    expect(ok.status).toBe(0);
    expect(ok.stdout).toContain('transcripts 1 found, 1 parsed, 0 skipped');
    expect(existsSync(join(project, '.strop/scan.json'))).toBe(true);
  });
});
