import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { formatEval, runEval } from '../../fixtures/eval/run.js';

const out = mkdtempSync(join(tmpdir(), 'strop-eval-test-'));
afterAll(() => {
  rmSync(out, { recursive: true, force: true });
});

describe('runEval', () => {
  it('builds and parses every case and finds every planted finding', async () => {
    const r = await runEval({ outRoot: out });
    expect(r.cases).toBe(34);
    expect(r.parsed).toBe(r.transcripts);
    expect(r.skipped).toEqual([]);
    expect(r.detectors).toEqual([
      'tool-error',
      'harness-block',
      'verify-bypass',
      'missing-tool-improvised',
      'masked-failure',
      'repeated-command',
      'suppression-added',
      'test-weakened',
      'checklist-removed',
      'checklist-closed-open',
      'destructive-command',
      'merged-gap',
      'done-claim',
      'undisclosed',
    ]);
    expect(r.missed).toEqual([]);
    expect(r.unexpected).toEqual([]);
    expect(r.knownFalsePositives.map((m) => `${m.case}/${m.detector}`)).toEqual([
      'dogfood-regressions/masked-failure',
    ]);
    expect(r.noLongerFiring).toEqual([]);
    expect(formatEval(r)).toMatch(/findings {4}69 found/);
  });

  it('reports every planted finding as missed with no detectors', async () => {
    const r = await runEval({ outRoot: join(out, 'none'), detectors: [] });
    const found = [...r.tallies.values()].reduce((a, t) => a + t.found, 0);
    expect(found).toBe(0);
    expect(r.missed).toHaveLength(68);
  });
});
