import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import type { Finding } from '../../src/detect/finding.js';
import { applyEvidenceMode, readLatestFindings, writeFindings } from '../../src/detect/store.js';

const dir = mkdtempSync(join(tmpdir(), 'strop-store-test-'));
afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

const f: Finding = {
  id: 'f_2026-01-05_ab12',
  detector: 'verify-bypass',
  class: 'workaround',
  severity: 'high',
  session: 'claude-code:x',
  summary: 's',
  evidence: [
    { event: 'claude-code:x#3', file: 'a.jsonl', line: 3, sha256: 'h', excerpt: 'git commit -n' },
  ],
  commits: [],
  link: null,
  judged: false,
};

describe('findings store', () => {
  it('keeps excerpts by default and drops them for pointers-only', () => {
    expect(applyEvidenceMode([f], 'excerpts')).toEqual([f]);
    expect(applyEvidenceMode([f], 'pointers-only')[0]?.evidence).toEqual([
      { event: 'claude-code:x#3', file: 'a.jsonl', line: 3, sha256: 'h' },
    ]);
    expect(f.evidence[0]?.excerpt).toBe('git commit -n');
  });

  it('writes one JSON line per finding and reads back the latest day', () => {
    writeFindings(dir, '2026-01-04', []);
    writeFindings(dir, '2026-01-05', [f, { ...f, id: 'f_2026-01-05_cd34' }]);
    const latest = readLatestFindings(dir);
    expect(latest?.file).toMatch(/2026-01-05\.jsonl$/);
    expect(latest?.findings.map((x) => x.id)).toEqual(['f_2026-01-05_ab12', 'f_2026-01-05_cd34']);
  });
});
