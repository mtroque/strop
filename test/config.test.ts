import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { globMatcher, loadConfig, redactPatterns, resolveUserPath } from '../src/config.js';

const dir = mkdtempSync(join(tmpdir(), 'strop-config-test-'));
afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe('config', () => {
  it('defaults every key when there is no file', () => {
    expect(loadConfig(join(dir, 'none'))).toEqual({
      exclude: [],
      sources: { claudeCode: { paths: [] } },
      redact: { patterns: [], entropy: true },
      evidence: 'excerpts',
      git: { graceMinutes: 30, fixWindow: 5, gh: 'auto' },
      detect: {
        toolError: { categories: [] },
        missingTool: { window: 10 },
        repeatedCommand: { min: 3 },
        checks: [],
        checklists: [],
      },
      measure: { labels: [], dormantDays: 60, notes: [] },
    });
  });

  it('reads strop.config.yaml and compiles redaction patterns', () => {
    writeFileSync(
      join(dir, 'strop.config.yaml'),
      'redact:\n  patterns:\n    - { name: ticket, regex: "ACME-\\\\d+", flags: i }\n',
    );
    const c = loadConfig(dir);
    const [p] = redactPatterns(c);
    expect(p?.regex.flags).toBe('gi');
    expect('acme-12 ACME-3'.replace(p?.regex ?? /x/, '#')).toBe('# #');
  });

  it('rejects unknown keys', () => {
    const d = mkdtempSync(join(dir, 'bad-'));
    writeFileSync(join(d, 'strop.config.yaml'), 'redcat: {}\n');
    expect(() => loadConfig(d)).toThrow(/strop.config.yaml/);
  });

  const m = globMatcher(['fixtures/**', 'test/data/', '*.snap', 'src/gen-?.ts']);

  it.each([
    'fixtures/cases/a/build.ts',
    'fixtures/x',
    'test/data/a.json',
    'a.snap',
    'src/gen-1.ts',
    './fixtures/a',
  ])('excludes %s', (p) => {
    expect(m(p)).toBe(true);
  });

  it.each(['src/fixtures.ts', 'test/a.test.ts', 'src/a.snap', 'src/gen-10.ts'])('keeps %s', (p) => {
    expect(m(p)).toBe(false);
  });

  it('excludes nothing without globs', () => {
    expect(globMatcher([])('anything')).toBe(false);
  });

  it('resolves ~ and relative paths', () => {
    expect(resolveUserPath('~/x', '/p', '/h')).toBe('/h/x');
    expect(resolveUserPath('x', '/p', '/h')).toBe('/p/x');
    expect(resolveUserPath('/abs', '/p', '/h')).toBe('/abs');
  });
});
