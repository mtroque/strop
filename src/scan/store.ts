/**
 * The scan stage's output, read by later stages: .strop/sessions/<id>.json per session and
 * .strop/scan.json with the coverage report. Both hold redacted data and are not committed.
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Session } from '../adapters/types.js';
import type { ScanResult } from './index.js';

export function sessionsDir(dataDir: string): string {
  return join(dataDir, 'sessions');
}

/** File name for a session id ("claude-code:<uuid>" -> "claude-code__<uuid>.json"). */
export function sessionFileName(id: string): string {
  return id.replace(/[^A-Za-z0-9._-]/g, '__') + '.json';
}

/** Writes the scan, replacing the previous one. */
export function writeScan(dataDir: string, result: ScanResult): void {
  const dir = sessionsDir(dataDir);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  for (const s of result.sessions) {
    writeFileSync(join(dir, sessionFileName(s.id)), JSON.stringify(s) + '\n');
  }
  const { sessions, ...coverage } = result;
  const summary = sessions.map((s) => ({
    id: s.id,
    file: s.file,
    events: s.events.length,
    ...(s.title !== undefined ? { title: s.title } : {}),
    branches: s.branches,
    versions: s.versions,
    ...(s.start !== undefined ? { start: s.start } : {}),
    ...(s.end !== undefined ? { end: s.end } : {}),
  }));
  writeFileSync(
    join(dataDir, 'scan.json'),
    JSON.stringify({ ...coverage, sessions: summary }, null, 2) + '\n',
  );
}

export function listStoredSessions(dataDir: string): string[] {
  const dir = sessionsDir(dataDir);
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => f.endsWith('.json'))
    .map((f) => (JSON.parse(readFileSync(join(dir, f), 'utf8')) as Session).id)
    .sort();
}

export class SessionLookupError extends Error {}

/**
 * Finds a stored session by full id ("claude-code:<uuid>"), bare id, or a unique prefix of either.
 */
export function loadSession(dataDir: string, query: string): Session {
  const ids = listStoredSessions(dataDir);
  if (ids.length === 0) {
    throw new SessionLookupError(`no scanned sessions in ${dataDir}; run \`strop scan\` first`);
  }
  const bare = (id: string) => id.slice(id.indexOf(':') + 1);
  const exact = ids.filter((id) => id === query || bare(id) === query);
  const matches =
    exact.length > 0
      ? exact
      : ids.filter((id) => id.startsWith(query) || bare(id).startsWith(query));
  if (matches.length === 0) throw new SessionLookupError(`no session matches "${query}"`);
  if (matches.length > 1) {
    throw new SessionLookupError(
      `"${query}" matches ${matches.length} sessions: ${matches.slice(0, 5).join(', ')}${matches.length > 5 ? ', …' : ''}`,
    );
  }
  const id = matches[0] ?? '';
  return JSON.parse(
    readFileSync(join(sessionsDir(dataDir), sessionFileName(id)), 'utf8'),
  ) as Session;
}
