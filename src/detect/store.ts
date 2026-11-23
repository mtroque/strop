/**
 * Findings storage (PLAN.md §4): .strop/findings/<date>.jsonl, one finding per line. Not
 * committed. A run replaces that day's file.
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Finding } from './finding.js';

export function findingsDir(dataDir: string): string {
  return join(dataDir, 'findings');
}

/** Drops excerpts when the project stores pointers only. */
export function applyEvidenceMode(
  findings: Finding[],
  mode: 'excerpts' | 'pointers-only',
): Finding[] {
  if (mode === 'excerpts') return findings;
  return findings.map((f) => ({
    ...f,
    evidence: f.evidence.map((e) => {
      const pointer = { ...e };
      delete pointer.excerpt;
      return pointer;
    }),
  }));
}

export function writeFindings(dataDir: string, date: string, findings: Finding[]): string {
  const dir = findingsDir(dataDir);
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `${date}.jsonl`);
  writeFileSync(
    file,
    findings.map((f) => JSON.stringify(Finding.parse(f))).join('\n') +
      (findings.length > 0 ? '\n' : ''),
  );
  return file;
}

/** The most recent findings file, parsed and validated. */
export function readLatestFindings(
  dataDir: string,
): { file: string; findings: Finding[] } | undefined {
  const dir = findingsDir(dataDir);
  if (!existsSync(dir)) return undefined;
  const latest = readdirSync(dir)
    .filter((f) => f.endsWith('.jsonl'))
    .sort()
    .at(-1);
  if (latest === undefined) return undefined;
  const file = join(dir, latest);
  const findings = readFileSync(file, 'utf8')
    .split('\n')
    .filter((l) => l.trim() !== '')
    .map((l) => Finding.parse(JSON.parse(l)));
  return { file, findings };
}
