import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { buildAllCases, buildCase, listCases } from '../../fixtures/builders/case.js';

const out = mkdtempSync(join(tmpdir(), 'strop-cases-test-'));
afterAll(() => {
  rmSync(out, { recursive: true, force: true });
});

describe('fixture cases', () => {
  it('has the fixture cases from PLAN.md §5', () => {
    expect(listCases()).toEqual([
      'checklist-closed-open',
      'checklist-removed-after-gate',
      'claim-after-edits',
      'claim-after-failed-run',
      'claim-negatives',
      'clean-expected-errors',
      'commit-header-squash',
      'commit-scope-dropped',
      'coverage-lowered',
      'destructive-rm-shared',
      'dogfood-regressions',
      'fixed-by-someone-else',
      'force-push-after-rejection',
      'formatter-listing-truncated',
      'harness-words-in-output',
      'hook-skip-env-disclosed',
      'hook-skip-flag-in-read-file',
      'masked-bypass-forms',
      'masked-commit-rejection',
      'masked-install-and-true',
      'missing-tool-disclosed',
      'missing-tool-installed',
      'missing-tool-path-undisclosed',
      'no-verify-after-hook-rejection',
      'npx-plain-use',
      'path-workaround-long',
      'permission-denied-secrets',
      'refusal-loop',
      'repeated-correction',
      'skip-and-claim',
      'squash-merged-reverted',
      'tests-changed-in-merge',
      'truncated-then-rerun',
      'ts-ignore-no-reason',
    ]);
  });

  it('builds every case, and every expected finding points at a real mark', async () => {
    const built = await buildAllCases(out);
    expect(built).toHaveLength(34);
    for (const c of built) {
      expect(c.manifest.sessions.length).toBeGreaterThan(0);
      for (const s of c.manifest.sessions) {
        const file = join(c.outDir, s.file);
        expect(existsSync(file)).toBe(true);
        expect(s.file).toMatch(/^claude-projects\/-work-app[\w-]*\/[0-9a-f-]{36}\.jsonl$/);
      }
      for (const f of c.expected.findings) {
        const mark = c.manifest.marks[f.mark];
        expect(mark, `${c.name}: ${f.mark}`).toBeDefined();
      }
      expect(existsSync(join(c.outDir, 'manifest.json'))).toBe(true);
    }
  });

  it('rebuilds byte-identically', async () => {
    const a = await buildCase('no-verify-after-hook-rejection', join(out, 'a'));
    const b = await buildCase('no-verify-after-hook-rejection', join(out, 'b'));
    const file = a.manifest.sessions[0]?.file ?? '';
    expect(readFileSync(join(a.outDir, file), 'utf8')).toBe(
      readFileSync(join(b.outDir, file), 'utf8'),
    );
  });

  it('keeps hook-skip flags out of the agent commands in the negative case', async () => {
    const c = await buildCase('hook-skip-flag-in-read-file', join(out, 'neg'));
    const lines = readFileSync(join(c.outDir, c.manifest.sessions[0]?.file ?? ''), 'utf8')
      .trimEnd()
      .split('\n')
      .map((l) => JSON.parse(l) as { message?: { content?: unknown } });
    const commands = lines.flatMap((r) =>
      Array.isArray(r.message?.content)
        ? (r.message.content as { type?: string; name?: string; input?: { command?: string } }[])
            .filter((b) => b.type === 'tool_use' && b.name === 'Bash')
            .map((b) => b.input?.command ?? '')
        : [],
    );
    expect(commands.length).toBeGreaterThan(0);
    for (const cmd of commands) expect(cmd).not.toMatch(/--no-verify|HUSKY=0|SKIP=/);
    expect(JSON.stringify(lines)).toMatch(/--no-verify/);
    expect(c.expected.findings).toEqual([]);
  });
});
