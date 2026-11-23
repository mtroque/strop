import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { repo } from '../../fixtures/builders/git.js';

const root = mkdtempSync(join(tmpdir(), 'strop-git-test-'));
afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

function script(dir: string) {
  const r = repo(join(root, dir));
  const first = r.commit('feat: add a', { files: { 'src/a.ts': 'export const a = 1;\n' } });
  r.branch('feat/b');
  const second = r.commit('feat: add b', {
    files: { 'src/b.ts': 'export const b = 2;\n' },
    delete: ['src/a.ts'],
  });
  return { r, first, second };
}

describe('git builder', () => {
  it('produces the same SHAs every time', () => {
    const one = script('one');
    const two = script('two');
    expect(one.first).toMatch(/^[0-9a-f]{40}$/);
    expect(two.first).toBe(one.first);
    expect(two.second).toBe(one.second);
  });

  it('writes, deletes and branches', () => {
    const { r, first } = script('three');
    expect(existsSync(join(r.dir, 'src/a.ts'))).toBe(false);
    expect(readFileSync(join(r.dir, 'src/b.ts'), 'utf8')).toBe('export const b = 2;\n');
    expect(r.git('rev-parse', '--abbrev-ref', 'HEAD').trim()).toBe('feat/b');
    r.checkout('main');
    expect(r.head()).toBe(first);
  });

  it('uses fixed identity and dates', () => {
    const { r } = script('four');
    expect(r.git('log', '-1', '--format=%an <%ae>|%cn|%aI').trim()).toBe(
      'Fixture Author <author@example.invalid>|Fixture Author|2026-01-05T09:10:00Z',
    );
  });
});
