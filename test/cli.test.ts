import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { createProgram } from '../src/cli/program.js';

const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as {
  version: string;
};

function run(args: string[]): { out: string; code: number | undefined } {
  let out = '';
  const program = createProgram()
    .exitOverride()
    .configureOutput({ writeOut: (s) => (out += s), writeErr: (s) => (out += s) });
  try {
    program.parse(args, { from: 'user' });
  } catch (e) {
    return { out, code: (e as { exitCode?: number }).exitCode };
  }
  return { out, code: undefined };
}

describe('strop CLI', () => {
  it('prints the package version for --version', () => {
    const r = run(['--version']);
    expect(r.out.trim()).toBe(pkg.version);
    expect(r.code).toBe(0);
  });

  it('accepts -v as well', () => {
    expect(run(['-v']).out.trim()).toBe(pkg.version);
  });

  it('names itself strop in help', () => {
    const r = run(['--help']);
    expect(r.out).toMatch(/^Usage: strop/);
  });
});
