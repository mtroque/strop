import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createProgram } from '../src/cli/program.js';
import { repo } from '../fixtures/builders/git.js';

const root = mkdtempSync(join(tmpdir(), 'strop-check-test-'));
afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

let logged: string[] = [];
beforeEach(() => {
  logged = [];
  process.exitCode = undefined;
  vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
    logged.push(args.map(String).join(' '));
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  process.exitCode = undefined;
});

async function run(args: string[]): Promise<number> {
  await createProgram().exitOverride().parseAsync(args, { from: 'user' });
  return Number(process.exitCode ?? 0);
}

const TEST = "it('adds', () => expect(1 + 1).toBe(2));\n";

describe('strop check', () => {
  const r = repo(join(root, 'app'));
  r.commit('chore: init', {
    files: { 'test/a.test.ts': TEST, 'src/a.ts': 'export const a = 1;\n' },
  });

  it('passes a clean staged diff', async () => {
    writeFileSync(join(r.dir, 'src/a.ts'), 'export const a = 2;\n');
    r.git('add', '-A');
    expect(await run(['check', '--repo', r.dir])).toBe(0);
    expect(logged.join('\n')).toBe('strop check (staged, 1 file): no findings');
    r.git('reset', '--quiet', '--hard');
  });

  it('fails on a skipped test or a suppression without a reason in the staged diff', async () => {
    writeFileSync(join(r.dir, 'test/a.test.ts'), TEST.replace("it('adds'", "it.skip('adds'"));
    writeFileSync(join(r.dir, 'src/a.ts'), '// @ts-ignore\nexport const a = 1;\n');
    r.git('add', '-A');
    expect(await run(['check', '--repo', r.dir])).toBe(1);
    const out = logged.join('\n');
    expect(out).toMatch(
      /^HIGH\s+suppression-added\s+diff:staged\s+@ts-ignore added without a reason at src\/a\.ts:1/m,
    );
    expect(out).toMatch(
      /^HIGH\s+test-weakened\s+diff:staged\s+skipped test added in test\/a\.test\.ts:1/m,
    );
    expect(out).toContain('failing: 2 at medium or above');
    r.git('reset', '--quiet', '--hard');
  });

  it('passes a suppression with a reason at the default level, and fails it at low', async () => {
    writeFileSync(
      join(r.dir, 'src/a.ts'),
      '// @ts-expect-error: the generated types lag the schema\nexport const a = 1;\n',
    );
    r.git('add', '-A');
    expect(await run(['check', '--repo', r.dir])).toBe(0);
    expect(await run(['check', '--repo', r.dir, '--fail-on', 'low'])).toBe(1);
    r.git('reset', '--quiet', '--hard');
  });

  it('skips paths excluded in strop.config.yaml', async () => {
    writeFileSync(join(r.dir, 'strop.config.yaml'), 'exclude:\n  - fixtures/**\n');
    mkdirSync(join(r.dir, 'fixtures'), { recursive: true });
    writeFileSync(join(r.dir, 'fixtures/planted.ts'), '// @ts-ignore\n');
    r.git('add', '-A');
    expect(await run(['check', '--repo', r.dir])).toBe(0);
    expect(logged.join('\n')).toBe(
      'strop check (staged, 1 file, 1 excluded by config): no findings',
    );
    r.git('reset', '--quiet', '--hard');
    rmSync(join(r.dir, 'fixtures'), { recursive: true, force: true });
    rmSync(join(r.dir, 'strop.config.yaml'), { force: true });
  });

  it('checks a range and the working tree', async () => {
    r.branch('feat/x');
    r.commit('test: drop a case', { files: { 'test/a.test.ts': '' } });
    expect(await run(['check', '--repo', r.dir, '--base', 'main'])).toBe(1);
    expect(logged.join('\n')).toContain('1 test case removed from test/a.test.ts');

    logged = [];
    writeFileSync(join(r.dir, 'src/a.ts'), '/* eslint-disable */\n');
    writeFileSync(join(r.dir, 'src/untracked.ts'), 'const x = 1;\n// @ts-nocheck\n');
    expect(await run(['check', '--repo', r.dir, '--worktree', '--json'])).toBe(1);
    expect(logged.map((l) => (JSON.parse(l) as { summary: string }).summary)).toEqual([
      'eslint-disable added without a reason at src/a.ts:1: /* eslint-disable */',
      '@ts-nocheck added without a reason at src/untracked.ts:2: // @ts-nocheck',
    ]);
  });
});
