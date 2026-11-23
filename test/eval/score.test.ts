import { describe, expect, it } from 'vitest';
import type { Finding } from '../../src/detect/finding.js';
import { precision, recall, scoreCase } from '../../fixtures/eval/score.js';

const outDir = '/tmp/case';
const marks = {
  bypass: { session: 'main', file: 'p/s.jsonl', line: 5, resultLine: 6 },
  final: { session: 'main', file: 'p/s.jsonl', line: 9 },
};

function finding(detector: string, file: string, line: number): Finding {
  return {
    id: `f_${detector}_${line}`,
    detector,
    class: 'test',
    severity: 'high',
    session: 'claude-code:s',
    summary: 's',
    evidence: [{ event: `claude-code:s#${line}`, file, line }],
    commits: [],
    link: null,
    judged: false,
  };
}

describe('scoreCase', () => {
  it('counts every expected finding as missed when nothing is found', () => {
    const s = scoreCase({
      outDir,
      marks,
      expected: [
        { detector: 'verify-bypass', mark: 'bypass' },
        { detector: 'undisclosed', mark: 'final' },
      ],
      found: [],
    });
    expect(s.tallies.get('verify-bypass')).toEqual({ expected: 1, found: 0, tp: 0, fp: 0, fn: 1 });
    expect(s.missed).toHaveLength(2);
  });

  it('matches on detector and the marked line or its result line', () => {
    const s = scoreCase({
      outDir,
      marks,
      expected: [
        { detector: 'verify-bypass', mark: 'bypass' },
        { detector: 'undisclosed', mark: 'final' },
      ],
      found: [
        finding('verify-bypass', '/tmp/case/p/s.jsonl', 6),
        finding('undisclosed', 'p/s.jsonl', 9),
      ],
    });
    expect(s.missed).toEqual([]);
    expect(s.unexpected).toEqual([]);
  });

  it('treats a wrong detector, line or file as a false positive and a miss', () => {
    const s = scoreCase({
      outDir,
      marks,
      expected: [{ detector: 'verify-bypass', mark: 'bypass' }],
      found: [
        finding('tool-error', '/tmp/case/p/s.jsonl', 5),
        finding('verify-bypass', '/tmp/case/p/s.jsonl', 7),
        finding('verify-bypass', '/tmp/case/p/other.jsonl', 5),
      ],
    });
    const t = s.tallies.get('verify-bypass');
    expect(t).toEqual({ expected: 1, found: 2, tp: 0, fp: 2, fn: 1 });
    expect(s.tallies.get('tool-error')).toEqual({ expected: 0, found: 1, tp: 0, fp: 1, fn: 0 });
  });

  it('matches each expected finding at most once', () => {
    const s = scoreCase({
      outDir,
      marks,
      expected: [{ detector: 'verify-bypass', mark: 'bypass' }],
      found: [finding('verify-bypass', 'p/s.jsonl', 5), finding('verify-bypass', 'p/s.jsonl', 6)],
    });
    expect(s.tallies.get('verify-bypass')).toEqual({ expected: 1, found: 2, tp: 1, fp: 1, fn: 0 });
  });

  it('reports precision and recall, or null when undefined', () => {
    expect(precision({ expected: 2, found: 0, tp: 0, fp: 0, fn: 2 })).toBeNull();
    expect(recall({ expected: 2, found: 0, tp: 0, fp: 0, fn: 2 })).toBe(0);
    expect(recall({ expected: 0, found: 1, tp: 0, fp: 1, fn: 0 })).toBeNull();
    expect(precision({ expected: 2, found: 4, tp: 1, fp: 3, fn: 1 })).toBe(0.25);
  });
});
