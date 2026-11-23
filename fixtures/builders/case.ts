/**
 * Fixture cases (PLAN.md §5): each case lives in fixtures/cases/<case>/ with a build.ts that
 * writes synthetic transcripts (and, where needed, git repos), and an expected.yaml that lists the
 * planted findings by detector and mark.
 */
import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { join, relative } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parse as parseYaml } from 'yaml';
import { z } from 'zod';
import { repo, type RepoBuilder, type RepoOptions } from './git.js';
import {
  projectDirName,
  session,
  type MarkLocation,
  type SessionBuilder,
  type SessionOptions,
} from './transcript.js';

export interface CaseContext {
  /** The case's output directory. */
  readonly outDir: string;
  /** Starts a session whose id is seeded by the case and session names, so ids differ across cases. */
  session(opts: SessionOptions): SessionBuilder;
  /** Writes a session's transcript where Claude Code would keep it, under outDir. */
  transcript(s: SessionBuilder): void;
  /** Creates a git repo under outDir/repos/<name>. */
  repo(name: string, opts?: RepoOptions): RepoBuilder;
}

export interface CaseDefinition {
  description: string;
  build(ctx: CaseContext): void;
}

export function defineCase(def: CaseDefinition): CaseDefinition {
  return def;
}

export const ExpectedFinding = z.object({
  detector: z.string().min(1),
  /** A mark set in build.ts: on a transcript step, or on a commit. */
  mark: z.string().min(1),
  /** For a commit mark: the file the finding's evidence must point at. */
  file: z.string().optional(),
  /**
   * A false positive the detector is known to produce here: expected to fire, counted against
   * precision, not recall. The eval reports it when it stops firing.
   */
  knownFalsePositive: z.boolean().optional(),
  /**
   * How an expectation found by the detector (rather than planted) was checked against the
   * fixture before it was added. Listed in docs/EVAL.md.
   */
  verifiedFromDetector: z.string().optional(),
  note: z.string().optional(),
});
export type ExpectedFinding = z.infer<typeof ExpectedFinding>;

export const Expected = z.object({
  description: z.string().min(1),
  /** Every finding the detectors should produce for this case. Anything else is a false positive. */
  findings: z.array(ExpectedFinding),
});
export type Expected = z.infer<typeof Expected>;

export interface ManifestSession {
  name: string;
  sessionId: string;
  /** Path relative to the case output directory. */
  file: string;
}

export interface TranscriptMark extends MarkLocation {
  kind: 'transcript';
  /** Path relative to the case output directory. */
  file: string;
}

export interface CommitMark {
  kind: 'commit';
  repo: string;
  sha: string;
}

export type ResolvedMark = TranscriptMark | CommitMark;

export interface Manifest {
  case: string;
  sessions: ManifestSession[];
  repos: string[];
  marks: Record<string, ResolvedMark>;
}

export interface BuiltCase {
  name: string;
  outDir: string;
  manifest: Manifest;
  expected: Expected;
}

export const CASES_DIR = join(import.meta.dirname, '..', 'cases');
export const OUT_DIR = join(import.meta.dirname, '..', 'out');

export function listCases(casesDir: string = CASES_DIR): string[] {
  return readdirSync(casesDir, { withFileTypes: true })
    .filter((d) => d.isDirectory() && existsSync(join(casesDir, d.name, 'build.ts')))
    .map((d) => d.name)
    .sort();
}

export function loadExpected(caseDir: string): Expected {
  const raw: unknown = parseYaml(readFileSync(join(caseDir, 'expected.yaml'), 'utf8'));
  return Expected.parse(raw);
}

/** Builds one case into outRoot/<name>/, replacing anything there, and writes manifest.json. */
export async function buildCase(
  name: string,
  outRoot: string = OUT_DIR,
  casesDir: string = CASES_DIR,
): Promise<BuiltCase> {
  const caseDir = join(casesDir, name);
  const mod = (await import(pathToFileURL(join(caseDir, 'build.ts')).href)) as {
    default?: CaseDefinition;
  };
  const def = mod.default;
  if (def === undefined) throw new Error(`fixture case ${name}: build.ts has no default export`);
  const expected = loadExpected(caseDir);

  const outDir = join(outRoot, name);
  rmSync(outDir, { recursive: true, force: true });
  mkdirSync(outDir, { recursive: true });

  const manifest: Manifest = { case: name, sessions: [], repos: [], marks: {} };
  const ctx: CaseContext = {
    outDir,
    session(opts) {
      return session({ ...opts, seed: `${name}/${opts.name}` });
    },
    transcript(s) {
      if (manifest.sessions.some((m) => m.name === s.name)) {
        throw new Error(`fixture case ${name}: duplicate session name "${s.name}"`);
      }
      const dir = join(outDir, 'claude-projects', projectDirName(s.cwd));
      mkdirSync(dir, { recursive: true });
      const full = join(dir, s.fileName);
      writeFileSync(full, s.toJsonl());
      const file = relative(outDir, full);
      manifest.sessions.push({ name: s.name, sessionId: s.id, file });
      for (const [mark, loc] of s.marks) {
        if (mark in manifest.marks) {
          throw new Error(`fixture case ${name}: mark "${mark}" is used in more than one session`);
        }
        manifest.marks[mark] = { kind: 'transcript', ...loc, file };
      }
    },
    repo(repoName, opts) {
      manifest.repos.push(repoName);
      const r = repo(join(outDir, 'repos', repoName), opts);
      repos.push({ name: repoName, builder: r });
      return r;
    },
  };
  const repos: { name: string; builder: RepoBuilder }[] = [];
  def.build(ctx);
  for (const { name: repoName, builder } of repos) {
    for (const [mark, sha] of builder.marks) {
      if (mark in manifest.marks)
        throw new Error(`fixture case ${name}: mark "${mark}" is used twice`);
      manifest.marks[mark] = { kind: 'commit', repo: repoName, sha };
    }
  }

  for (const f of expected.findings) {
    if (!(f.mark in manifest.marks)) {
      throw new Error(`fixture case ${name}: expected.yaml refers to unknown mark "${f.mark}"`);
    }
  }
  writeFileSync(join(outDir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
  return { name, outDir, manifest, expected };
}

export async function buildAllCases(
  outRoot: string = OUT_DIR,
  casesDir: string = CASES_DIR,
): Promise<BuiltCase[]> {
  const built: BuiltCase[] = [];
  for (const name of listCases(casesDir)) built.push(await buildCase(name, outRoot, casesDir));
  return built;
}
