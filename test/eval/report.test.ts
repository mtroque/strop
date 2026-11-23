import { describe, expect, it } from 'vitest';
import {
  checkBaseline,
  README_END,
  README_START,
  updateReadme,
  type Baseline,
} from '../../fixtures/eval/report.js';
import type { EvalResult } from '../../fixtures/eval/run.js';

const scores = (p: number | null, r: number | null): Baseline => ({
  detectors: { 'verify-bypass': { precision: p, recall: r } },
});

describe('baseline gate', () => {
  it('passes when nothing dropped and reports improvements', () => {
    expect(checkBaseline(scores(1, 1), scores(1, 1))).toEqual({ failures: [], improvements: [] });
    expect(checkBaseline(scores(1, 1), scores(0.5, 1)).improvements).toEqual([
      'verify-bypass precision: 0.50 -> 1.00',
    ]);
  });

  it('fails on a drop in precision or recall, or a detector that stopped finding anything', () => {
    expect(checkBaseline(scores(0.9, 1), scores(1, 1)).failures).toEqual([
      'verify-bypass precision dropped: 1.00 -> 0.90',
    ]);
    expect(checkBaseline(scores(1, 0.5), scores(1, 1)).failures).toEqual([
      'verify-bypass recall dropped: 1.00 -> 0.50',
    ]);
    expect(checkBaseline(scores(null, 0), scores(1, 1)).failures).toHaveLength(2);
  });

  it('fails for a detector with no baseline', () => {
    expect(checkBaseline(scores(1, 1), undefined).failures).toEqual([
      'verify-bypass: no baseline recorded; run `pnpm eval --update` and commit it',
    ]);
  });
});

describe('README table', () => {
  const result: EvalResult = {
    cases: 2,
    transcripts: 2,
    parsed: 2,
    skipped: [],
    adapters: ['claude-code'],
    detectors: ['verify-bypass'],
    tallies: new Map([['verify-bypass', { expected: 2, found: 2, tp: 2, fp: 0, fn: 0 }]]),
    missed: [],
    unexpected: [],
    knownFalsePositives: [],
    noLongerFiring: [],
  };

  it('replaces only the text between the markers', () => {
    const readme = `# X\n\n${README_START}\nold\n${README_END}\n\nafter\n`;
    const out = updateReadme(readme, result);
    expect(out.startsWith('# X\n\n')).toBe(true);
    expect(out.endsWith(`${README_END}\n\nafter\n`)).toBe(true);
    expect(out).toContain('| `verify-bypass` | 2 | 2 | 2 | 0 | 0 | 1.00 | 1.00 |');
    expect(out).not.toContain('old');
    expect(updateReadme(out, result)).toBe(out);
  });

  it('requires the markers', () => {
    expect(() => updateReadme('# X\n', result)).toThrow(/markers/);
  });
});
