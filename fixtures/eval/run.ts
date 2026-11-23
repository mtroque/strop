import { homedir } from 'node:os';
import { join } from 'node:path';
import { adapters as registeredAdapters } from '../../src/adapters/index.js';
import type { Adapter, Session } from '../../src/adapters/types.js';
import { detectAll, detectors as registeredDetectors } from '../../src/detect/index.js';
import { DEFAULT_DETECT_CONFIG, type Detector } from '../../src/detect/types.js';
import type { Finding } from '../../src/detect/finding.js';
import { Config } from '../../src/config.js';
import { buildLinks, gitLookup } from '../../src/git/context.js';
import { Repo } from '../../src/git/repo.js';
import { createRedactor } from '../../src/redact/index.js';
import { buildAllCases, OUT_DIR } from '../builders/case.js';
import {
  mergeTallies,
  precision,
  recall,
  scoreCase,
  type DetectorTally,
  type Miss,
} from './score.js';

const FIXTURE_CONFIG = Config.parse({ git: { gh: 'off' } });

export interface EvalOptions {
  outRoot?: string;
  casesDir?: string;
  adapters?: readonly Adapter[];
  detectors?: readonly Detector[];
}

export interface EvalResult {
  cases: number;
  transcripts: number;
  parsed: number;
  skipped: { file: string; reason: string }[];
  adapters: string[];
  detectors: string[];
  tallies: Map<string, DetectorTally>;
  missed: (Miss & { case: string })[];
  unexpected: (Finding & { case: string })[];
  knownFalsePositives: (Miss & { case: string })[];
  noLongerFiring: (Miss & { case: string })[];
}

export async function runEval(opts: EvalOptions = {}): Promise<EvalResult> {
  const adapters = opts.adapters ?? registeredAdapters;
  const detectors = opts.detectors ?? registeredDetectors;
  const built = await buildAllCases(opts.outRoot ?? OUT_DIR, opts.casesDir);
  const redact = createRedactor({ home: homedir() });

  const result: EvalResult = {
    cases: built.length,
    transcripts: 0,
    parsed: 0,
    skipped: [],
    adapters: adapters.map((a) => a.name),
    detectors: detectors.map((d) => d.name),
    tallies: new Map(),
    missed: [],
    unexpected: [],
    knownFalsePositives: [],
    noLongerFiring: [],
  };

  for (const c of built) {
    const sessions: Session[] = [];
    for (const s of c.manifest.sessions) {
      result.transcripts += 1;
      const file = join(c.outDir, s.file);
      const adapter = adapters.find((a) => a.accepts(file));
      if (adapter === undefined) {
        result.skipped.push({ file, reason: 'no registered adapter accepts it' });
        continue;
      }
      sessions.push(...adapter.parse(file, { redact }).sessions);
      result.parsed += 1;
    }
    // A case's first repo is the project its sessions worked in (gh is off for fixtures).
    const repoName = c.manifest.repos[0];
    const links =
      repoName !== undefined
        ? buildLinks(sessions, new Repo(join(c.outDir, 'repos', repoName)), FIXTURE_CONFIG)
        : undefined;
    const config = { ...DEFAULT_DETECT_CONFIG, defaultBranch: links?.defaultBranch ?? 'main' };
    const found = detectAll(sessions, config, detectors, gitLookup(links));
    const score = scoreCase({
      outDir: c.outDir,
      marks: c.manifest.marks,
      expected: c.expected.findings,
      found,
    });
    mergeTallies(result.tallies, score.tallies);
    result.missed.push(...score.missed.map((m) => ({ ...m, case: c.name })));
    result.unexpected.push(...score.unexpected.map((f) => ({ ...f, case: c.name })));
    result.knownFalsePositives.push(
      ...score.knownFalsePositives.map((m) => ({ ...m, case: c.name })),
    );
    result.noLongerFiring.push(...score.noLongerFiring.map((m) => ({ ...m, case: c.name })));
  }
  return result;
}

function fmt(n: number | null): string {
  return n === null ? '-' : n.toFixed(2);
}

export function formatEval(r: EvalResult): string {
  const totalExpected = [...r.tallies.values()].reduce((a, t) => a + t.expected, 0);
  const totalFound = [...r.tallies.values()].reduce((a, t) => a + t.found, 0);
  const lines = [
    `cases       ${r.cases} built, ${totalExpected} planted findings`,
    `adapters    ${r.adapters.length} registered${r.adapters.length ? ` (${r.adapters.join(', ')})` : ''}`,
    `transcripts ${r.transcripts} found, ${r.parsed} parsed, ${r.skipped.length} skipped` +
      (r.skipped.length ? ' (no registered adapter accepts them)' : ''),
    `detectors   ${r.detectors.length} registered${r.detectors.length ? ` (${r.detectors.join(', ')})` : ''}`,
    `findings    ${totalFound} found`,
    '',
  ];
  const header = ['detector', 'expected', 'found', 'tp', 'fp', 'fn', 'precision', 'recall'];
  const rows = [...r.tallies.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([d, t]) => [
      d + (r.detectors.includes(d) ? '' : ' (not implemented)'),
      String(t.expected),
      String(t.found),
      String(t.tp),
      String(t.fp),
      String(t.fn),
      fmt(precision(t)),
      fmt(recall(t)),
    ]);
  const widths = header.map((h, i) =>
    Math.max(h.length, ...rows.map((row) => row[i]?.length ?? 0)),
  );
  const render = (cells: string[]) =>
    cells
      .map((c, i) => (i === 0 ? c.padEnd(widths[i] ?? 0) : c.padStart(widths[i] ?? 0)))
      .join('  ');
  lines.push(render(header), ...rows.map(render));
  return lines.join('\n');
}
