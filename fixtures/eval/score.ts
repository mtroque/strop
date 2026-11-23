/**
 * Scores detector output against a case's expected.yaml (PLAN.md §5, precision and recall).
 * A finding matches an expected entry when the detector is the same and one of its evidence
 * pointers lands on the marked step: its file and either the step's line or its result line.
 */
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import type { Finding } from '../../src/detect/finding.js';
import type { ExpectedFinding, ResolvedMark } from '../builders/case.js';

export interface CaseScoreInput {
  outDir: string;
  marks: Record<string, ResolvedMark>;
  expected: ExpectedFinding[];
  found: Finding[];
}

export interface DetectorTally {
  expected: number;
  found: number;
  tp: number;
  fp: number;
  fn: number;
}

export interface Miss {
  detector: string;
  mark: string;
}

export interface CaseScore {
  tallies: Map<string, DetectorTally>;
  missed: Miss[];
  unexpected: Finding[];
}

function expandHome(p: string): string {
  return p === '~' || p.startsWith('~/') ? join(homedir(), p.slice(1)) : p;
}

export function evidenceHitsMark(f: Finding, mark: ResolvedMark, outDir: string): boolean {
  const target = resolve(outDir, mark.file);
  return f.evidence.some(
    (e) =>
      e.file !== undefined &&
      e.line !== undefined &&
      resolve(outDir, expandHome(e.file)) === target &&
      (e.line === mark.line || e.line === mark.resultLine),
  );
}

function tally(map: Map<string, DetectorTally>, detector: string): DetectorTally {
  let t = map.get(detector);
  if (t === undefined) {
    t = { expected: 0, found: 0, tp: 0, fp: 0, fn: 0 };
    map.set(detector, t);
  }
  return t;
}

export function scoreCase(input: CaseScoreInput): CaseScore {
  const tallies = new Map<string, DetectorTally>();
  const unmatched = [...input.found];
  const missed: Miss[] = [];

  for (const exp of input.expected) {
    const t = tally(tallies, exp.detector);
    t.expected += 1;
    const mark = input.marks[exp.mark];
    if (mark === undefined) throw new Error(`unknown mark "${exp.mark}"`);
    const i = unmatched.findIndex(
      (f) => f.detector === exp.detector && evidenceHitsMark(f, mark, input.outDir),
    );
    if (i === -1) {
      t.fn += 1;
      missed.push({ detector: exp.detector, mark: exp.mark });
    } else {
      t.tp += 1;
      unmatched.splice(i, 1);
    }
  }
  for (const f of input.found) tally(tallies, f.detector).found += 1;
  for (const f of unmatched) tally(tallies, f.detector).fp += 1;
  return { tallies, missed, unexpected: unmatched };
}

export function mergeTallies(into: Map<string, DetectorTally>, from: Map<string, DetectorTally>) {
  for (const [d, t] of from) {
    const acc = tally(into, d);
    acc.expected += t.expected;
    acc.found += t.found;
    acc.tp += t.tp;
    acc.fp += t.fp;
    acc.fn += t.fn;
  }
}

/** Precision, or null when the detector found nothing. */
export function precision(t: DetectorTally): number | null {
  return t.found === 0 ? null : t.tp / t.found;
}

/** Recall, or null when nothing was expected. */
export function recall(t: DetectorTally): number | null {
  return t.expected === 0 ? null : t.tp / t.expected;
}
