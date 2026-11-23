import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { formatEval, runEval } from '../../fixtures/eval/run.js';

const out = mkdtempSync(join(tmpdir(), 'strop-eval-test-'));
afterAll(() => {
  rmSync(out, { recursive: true, force: true });
});

describe('runEval with the M1 registries (adapter, no detectors)', () => {
  it('builds and parses every case, and reports 0 found', async () => {
    const r = await runEval({ outRoot: out });
    expect(r.cases).toBe(3);
    expect(r.transcripts).toBe(3);
    expect(r.parsed).toBe(3);
    expect(r.skipped).toEqual([]);
    expect(r.detectors).toEqual([]);
    const found = [...r.tallies.values()].reduce((a, t) => a + t.found, 0);
    expect(found).toBe(0);
    expect(r.missed).toHaveLength(6);
    expect(formatEval(r)).toMatch(/findings {4}0 found/);
  });
});
