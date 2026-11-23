/**
 * `strop scan`: find transcripts, parse them through the adapters, and report coverage
 * (PLAN.md §2): which sources were looked in, how many sessions were found and parsed, and which
 * files were skipped and why.
 */
import { existsSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { claudeProjectDirs } from '../adapters/claude-code/locate.js';
import type { Adapter, Session } from '../adapters/types.js';
import { resolveUserPath, type Config } from '../config.js';
import type { Redact } from '../redact/index.js';

export interface ScanOptions {
  project: string;
  home: string;
  config: Config;
  adapters: readonly Adapter[];
  redact: Redact;
  /** Explicit paths. When given, the default Claude Code locations are not searched. */
  paths?: string[];
}

export interface SourceReport {
  path: string;
  origin: 'claude-code project' | 'claude-code worktree' | '--path' | 'config';
  exists: boolean;
  transcripts: number;
  otherFiles: number;
}

export interface FileReport {
  file: string;
  status: 'parsed' | 'skipped';
  reason?: string;
  adapter?: string;
  sessions: string[];
  events: number;
  badLines: number[];
  ignoredTypes: Record<string, number>;
  duplicates: number;
  /** Sessions in this file whose id was already read from another file; not included. */
  repeatedSessions?: { id: string; firstFile: string }[];
}

export interface ScanResult {
  project: string;
  /** Per adapter, the agent version its harness strings were taken from. */
  harnessVersions: Record<string, string>;
  sources: SourceReport[];
  files: FileReport[];
  sessions: Session[];
}

/** All files under a path (or the path itself if it's a file), sorted. */
function walk(path: string): string[] {
  const st = statSync(path);
  if (st.isFile()) return [path];
  if (!st.isDirectory()) return [];
  return readdirSync(path, { withFileTypes: true })
    .sort((a, b) => a.name.localeCompare(b.name))
    .flatMap((d) => {
      const full = join(path, d.name);
      if (d.isDirectory()) return walk(full);
      return d.isFile() ? [full] : [];
    });
}

export function scan(opts: ScanOptions): ScanResult {
  const { redact } = opts;
  const roots: { path: string; origin: SourceReport['origin'] }[] = [];
  if (opts.paths !== undefined && opts.paths.length > 0) {
    for (const p of opts.paths) {
      roots.push({ path: resolveUserPath(p, opts.project, opts.home), origin: '--path' });
    }
  } else {
    claudeProjectDirs(opts.project, opts.home).forEach((path, i) => {
      roots.push({ path, origin: i === 0 ? 'claude-code project' : 'claude-code worktree' });
    });
    for (const p of opts.config.sources.claudeCode.paths) {
      roots.push({ path: resolveUserPath(p, opts.project, opts.home), origin: 'config' });
    }
  }

  const result: ScanResult = {
    project: redact(opts.project),
    harnessVersions: Object.fromEntries(
      opts.adapters.flatMap((a) =>
        a.harnessVersion !== undefined ? [[a.name, a.harnessVersion]] : [],
      ),
    ),
    sources: [],
    files: [],
    sessions: [],
  };
  const seenFiles = new Set<string>();
  const sessionFiles = new Map<string, string>();

  for (const root of roots) {
    const source: SourceReport = {
      path: redact(root.path),
      origin: root.origin,
      exists: existsSync(root.path),
      transcripts: 0,
      otherFiles: 0,
    };
    result.sources.push(source);
    if (!source.exists) continue;

    for (const file of walk(root.path)) {
      if (!file.endsWith('.jsonl')) {
        source.otherFiles += 1;
        continue;
      }
      const real = realpathSync(file);
      if (seenFiles.has(real)) continue;
      seenFiles.add(real);
      source.transcripts += 1;

      const report: FileReport = {
        file: redact(file),
        status: 'skipped',
        sessions: [],
        events: 0,
        badLines: [],
        ignoredTypes: {},
        duplicates: 0,
      };
      result.files.push(report);
      const adapter = opts.adapters.find((a) => a.accepts(file));
      if (adapter === undefined) {
        report.reason = 'no adapter recognizes the format';
        continue;
      }
      try {
        const parsed = adapter.parse(file, { redact });
        report.adapter = adapter.name;
        report.badLines = parsed.stats.badLines;
        report.ignoredTypes = parsed.stats.ignoredTypes;
        report.duplicates = parsed.stats.duplicates;
        const nonEmpty = parsed.sessions.filter((s) => s.events.length > 0);
        if (nonEmpty.length === 0) {
          report.reason = 'no conversation events';
          continue;
        }
        // A session id seen in an earlier file is reported, never merged or overwritten.
        const withEvents = nonEmpty.filter((s) => !sessionFiles.has(s.id));
        const repeated = nonEmpty.filter((s) => sessionFiles.has(s.id));
        if (repeated.length > 0) {
          report.repeatedSessions = repeated.map((s) => ({
            id: s.id,
            firstFile: sessionFiles.get(s.id) ?? '',
          }));
        }
        if (withEvents.length === 0) {
          report.reason = `session id already read from ${repeated[0] ? (sessionFiles.get(repeated[0].id) ?? '') : ''}`;
          continue;
        }
        for (const s of withEvents) sessionFiles.set(s.id, report.file);
        report.status = 'parsed';
        report.sessions = withEvents.map((s) => s.id);
        report.events = withEvents.reduce((n, s) => n + s.events.length, 0);
        result.sessions.push(...withEvents);
      } catch (e) {
        report.reason = `parse error: ${redact(e instanceof Error ? e.message : String(e))}`;
      }
    }
  }
  return result;
}
