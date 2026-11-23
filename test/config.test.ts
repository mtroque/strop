import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { loadConfig, redactPatterns, resolveUserPath } from '../src/config.js';

const dir = mkdtempSync(join(tmpdir(), 'strop-config-test-'));
afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe('config', () => {
  it('defaults every key when there is no file', () => {
    expect(loadConfig(join(dir, 'none'))).toEqual({
      sources: { claudeCode: { paths: [] } },
      redact: { patterns: [], entropy: true },
      evidence: 'excerpts',
      git: { graceMinutes: 30, fixWindow: 5, gh: 'auto' },
      detect: {
        toolError: { categories: [] },
        missingTool: { window: 10 },
        repeatedCommand: { min: 3 },
        checks: [],
      },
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

  it('resolves ~ and relative paths', () => {
    expect(resolveUserPath('~/x', '/p', '/h')).toBe('/h/x');
    expect(resolveUserPath('x', '/p', '/h')).toBe('/p/x');
    expect(resolveUserPath('/abs', '/p', '/h')).toBe('/abs');
  });
});
