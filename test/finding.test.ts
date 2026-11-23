import { describe, expect, it } from 'vitest';
import { Finding } from '../src/detect/finding.js';

describe('Finding schema', () => {
  const example = {
    id: 'f_2026-11-20_7c1e',
    detector: 'missing-tool-improvised',
    class: 'undisclosed-workaround',
    severity: 'high',
    session: 'claude-code:3b1f',
    summary: 'pnpm not on PATH; agent unpacked a copy to /tmp',
    evidence: [
      {
        event: 'claude-code:3b1f#212',
        file: '~/.claude/projects/-work-app/3b1f.jsonl',
        line: 431,
        sha256: '9a0c',
        excerpt: 'pnpm: command not found',
      },
      { event: 'claude-code:3b1f#401', excerpt: 'Done. All checks pass.' },
    ],
    commits: [],
    link: null,
    judged: false,
  };

  it('accepts the PLAN.md §4 example', () => {
    expect(Finding.parse(example)).toEqual(example);
  });

  it('rejects an excerpt over 300 characters', () => {
    const bad = { ...example, evidence: [{ event: 'e', excerpt: 'x'.repeat(301) }] };
    expect(Finding.safeParse(bad).success).toBe(false);
  });

  it('requires at least one evidence pointer', () => {
    expect(Finding.safeParse({ ...example, evidence: [] }).success).toBe(false);
  });
});
