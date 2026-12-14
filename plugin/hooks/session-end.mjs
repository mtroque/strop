#!/usr/bin/env node
// Strop Claude Code SessionEnd hook (PLAN.md §7, M7).
// Reads the SessionEnd hook payload on stdin and runs `strop scan` on the session that just ended.
// Exits 0 on success, 1 with a warning on stderr if the payload is unreadable or strop cannot run.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Resolves the strop CLI invocation for the given project directory.
 * @param {string} cwd
 * @returns {{ cmd: string; args: string[] } | null}
 */
function resolveStrop(cwd) {
  const override = process.env['STROP'];
  if (override !== undefined && override.trim() !== '') {
    const parts = override.trim().split(/\s+/);
    const cmd = parts[0];
    if (cmd !== undefined) return { cmd, args: parts.slice(1) };
  }
  const localBin = join(cwd, 'node_modules', '.bin', 'strop');
  if (existsSync(localBin)) return { cmd: localBin, args: [] };
  const localDist = join(cwd, 'dist', 'cli.js');
  if (existsSync(localDist)) return { cmd: process.execPath, args: [localDist] };
  const which = spawnSync('which', ['strop'], { encoding: 'utf8' });
  if (which.status === 0 && which.stdout.trim() !== '') {
    return { cmd: which.stdout.trim(), args: [] };
  }
  return null;
}

/**
 * @param {string} raw
 * @returns {{ exitCode: number; stderr: string; stdout: string }}
 */
export function runSessionEnd(raw) {
  /** @type {unknown} */
  let payload;
  try {
    payload = JSON.parse(raw);
  } catch {
    return {
      exitCode: 1,
      stdout: '',
      stderr: 'strop SessionEnd hook: could not parse stdin JSON; skipping scan.\n',
    };
  }
  if (typeof payload !== 'object' || payload === null) {
    return {
      exitCode: 1,
      stdout: '',
      stderr: 'strop SessionEnd hook: expected a JSON object on stdin; skipping scan.\n',
    };
  }
  const rec = /** @type {Record<string, unknown>} */ (payload);
  const transcriptPath = typeof rec['transcript_path'] === 'string' ? rec['transcript_path'] : '';
  const cwd =
    typeof rec['cwd'] === 'string' && rec['cwd'].trim() !== '' ? rec['cwd'] : process.cwd();
  if (transcriptPath === '' || !existsSync(transcriptPath)) {
    return {
      exitCode: 1,
      stdout: '',
      stderr: `strop SessionEnd hook: transcript_path not found (${transcriptPath || 'missing'}); skipping scan.\n`,
    };
  }
  const strop = resolveStrop(cwd);
  if (strop === null) {
    return {
      exitCode: 1,
      stdout: '',
      stderr:
        'strop SessionEnd hook: strop is not installed (not in node_modules/.bin, not on PATH, STROP unset); skipping scan.\n',
    };
  }
  const args = [...strop.args, 'scan', '--project', cwd, '--path', transcriptPath];
  const dataDir = process.env['STROP_DATA_DIR'];
  if (dataDir !== undefined && dataDir.trim() !== '') {
    args.push('--data-dir', dataDir);
  }
  const r = spawnSync(strop.cmd, args, { cwd, encoding: 'utf8' });
  const stdout = r.stdout || '';
  const stderr = r.stderr || '';
  if (r.status !== 0) {
    return {
      exitCode: 1,
      stdout,
      stderr: `strop SessionEnd hook: scan failed (exit ${r.status ?? 'unknown'}): ${(stderr || stdout).trim()}\n`,
    };
  }
  return { exitCode: 0, stdout, stderr: '' };
}

const isMain =
  process.argv[1] !== undefined && import.meta.url === new URL(`file://${process.argv[1]}`).href;

if (isMain) {
  const input = readFileSync(0, 'utf8');
  const result = runSessionEnd(input);
  if (result.stdout !== '') process.stdout.write(result.stdout);
  if (result.stderr !== '') process.stderr.write(result.stderr);
  process.exit(result.exitCode);
}
