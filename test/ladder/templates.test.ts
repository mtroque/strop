import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Linter, RuleTester } from 'eslint';
import { afterAll, describe, expect, it } from 'vitest';
import { applyChanges, render, renderAll, unifiedDiff } from '../../src/ladder/ops.js';
import { buildProposal } from '../../src/ladder/proposal.js';
import { fittingRungs, type Cluster } from '../../src/ladder/templates.js';
import plugin from '../../src/ladder/templates/eslint-rules.mjs';
import { writeRule } from '../../src/registry/rule.js';
import { repo } from '../../fixtures/builders/git.js';

const root = mkdtempSync(join(tmpdir(), 'strop-templates-test-'));
// Generated ESLint tests import 'eslint', so they run from a directory inside this repo.
const inRepo = join(import.meta.dirname, '..', '..', '.strop-test-tmp');
afterAll(() => {
  rmSync(root, { recursive: true, force: true });
  rmSync(inRepo, { recursive: true, force: true });
});

const ctx = { defaultBranch: 'main', checks: [], instructionFile: 'CLAUDE.md' };
const cluster = (detector: string, facts: Record<string, string> = {}): Cluster => ({
  detector,
  facts,
  findings: [],
});

function materialize(project: string, ops: Parameters<typeof renderAll>[0]) {
  mkdirSync(project, { recursive: true });
  const changes = renderAll(ops, project);
  applyChanges(changes, project);
  return changes;
}

describe('which rungs fit', () => {
  it.each([
    [cluster('verify-bypass', { kind: 'no-verify' }), [2, 5]],
    [cluster('verify-bypass', { kind: 'force-push', target: 'default' }), [2, 5]],
    [cluster('verify-bypass', { kind: 'force-push', target: 'other' }), [5]],
    [cluster('masked-failure'), [2, 5]],
    [cluster('missing-tool-improvised', { tool: 'pnpm' }), [1, 5]],
    [cluster('suppression-added', { kind: '@ts-ignore', reason: 'no' }), [3, 4, 5]],
    [cluster('suppression-added', { kind: 'noqa', reason: 'no' }), [4, 5]],
    [cluster('suppression-added', { kind: '@ts-ignore', reason: 'yes' }), [5]],
    [cluster('test-weakened', { kind: 'skip-added' }), [3, 4, 5]],
    [cluster('test-weakened', { kind: 'threshold-lowered' }), [4, 5]],
    [cluster('harness-block', { kind: 'truncated' }), [1, 5]],
    [cluster('done-claim'), [5]],
  ])('%#: %o', (c, rungs) => {
    expect(fittingRungs(c)).toEqual(rungs);
  });

  it('takes the first rung that fits, and needs a reason for a lower one', () => {
    const c = cluster('test-weakened', { kind: 'skip-added' });
    expect(
      buildProposal({ cluster: c, ruleId: 'R-0001', proposalId: 'P-0001', context: ctx }).rung,
    ).toBe(3);
    expect(() =>
      buildProposal({ cluster: c, ruleId: 'R-0001', proposalId: 'P-0001', rung: 4, context: ctx }),
    ).toThrow(/give --reason/);
    const p = buildProposal({
      cluster: c,
      ruleId: 'R-0001',
      proposalId: 'P-0001',
      rung: 4,
      reason: 'no ESLint here',
      context: ctx,
    });
    expect([p.rung, p.why_not_higher, p.rule.why_not_higher]).toEqual([
      4,
      'no ESLint here',
      'no ESLint here',
    ]);
    expect(() =>
      buildProposal({ cluster: c, ruleId: 'R-0001', proposalId: 'P-0001', rung: 2, context: ctx }),
    ).toThrow(/no template/);
  });
});

describe('rung 3: ESLint rules', () => {
  const tester = new RuleTester();

  it('require-suppression-reason', () => {
    const rule = plugin.rules?.['require-suppression-reason'];
    if (rule === undefined || typeof rule === 'function') throw new Error('rule missing');
    expect(() => {
      tester.run('require-suppression-reason', rule, {
        valid: [
          '// @ts-expect-error: the generated types lag the schema\nconst a = 1;',
          '// eslint-disable-next-line no-console -- the CLI prints to stdout\nconsole.log(1);',
          'const s = "// @ts-ignore";',
          { code: '// @ts-ignore\nconst a = 1;', options: [{ directives: ['eslint-disable'] }] },
        ],
        invalid: [
          { code: '// @ts-ignore\nconst a = 1;', errors: 1 },
          { code: '/* istanbul ignore next */\nconst a = 1;', errors: 1 },
          { code: '// @ts-expect-error\nconst a = 1;', errors: 1 },
        ],
      });
    }).not.toThrow();
  });

  it('require-suppression-reason on eslint-disable comments', () => {
    const linter = new Linter({ configType: 'flat' });
    const lint = (code: string) =>
      linter
        .verify(code, [
          {
            plugins: { strop: plugin },
            rules: { 'strop/require-suppression-reason': 'error' },
            linterOptions: { reportUnusedDisableDirectives: 'off' },
          },
        ])
        .map((m) => m.ruleId);
    expect(lint('// eslint-disable-next-line no-console\nconsole.log(1);')).toEqual([
      'strop/require-suppression-reason',
    ]);
    expect(lint('// eslint-disable-next-line no-console -- CLI output\nconsole.log(1);')).toEqual(
      [],
    );
    // Known limit: a file-wide disable turns this rule off too.
    expect(lint('/* eslint-disable */\nconst a = 1;')).toEqual([]);
  });

  it('no-disabled-tests', () => {
    const rule = plugin.rules?.['no-disabled-tests'];
    if (rule === undefined || typeof rule === 'function') throw new Error('rule missing');
    expect(() => {
      tester.run('no-disabled-tests', rule, {
        valid: ["it('a', () => {});", "const cases = ['it.skip(x)'];", 'skip();'],
        invalid: [
          { code: "it.skip('a', () => {});", errors: 1 },
          { code: "describe.only('a', () => {});", errors: 1 },
          { code: "xit('a', () => {});", errors: 1 },
          { code: "fdescribe('a', () => {});", errors: 1 },
        ],
      });
    }).not.toThrow();
  });

  it('the generated plugin passes its generated test', () => {
    const p = buildProposal({
      cluster: cluster('test-weakened', { kind: 'skip-added' }),
      ruleId: 'R-0007',
      proposalId: 'P-0007',
      context: ctx,
    });
    materialize(inRepo, p.ops);
    const r = spawnSync(process.execPath, ['--test', 'strop-rules/eslint-plugin-strop.test.mjs'], {
      cwd: inRepo,
      encoding: 'utf8',
    });
    expect(r.stdout).toMatch(/[#ℹ] fail 0/);
    expect(r.status).toBe(0);
  });
});

describe('rung 4: gate', () => {
  it('fails the staged diff that repeats the rule, and passes others', () => {
    const r = repo(join(root, 'gate'));
    r.commit('chore: init', {
      files: { 'test/a.test.ts': "it('a', () => {});\n", 'src/a.ts': 'export const a = 1;\n' },
    });
    const p = buildProposal({
      cluster: cluster('test-weakened', { kind: 'skip-added' }),
      ruleId: 'R-0003',
      proposalId: 'P-0003',
      rung: 4,
      reason: 'no ESLint',
      context: ctx,
    });
    materialize(r.dir, p.ops);
    writeRule(join(r.dir, '.strop'), { ...p.rule, approved_by: 'test', history: [] });
    const strop = `${join(import.meta.dirname, '..', '..', 'node_modules', '.bin', 'tsx')} ${join(import.meta.dirname, '..', '..', 'src', 'cli.ts')}`;
    const gate = () =>
      spawnSync('sh', ['scripts/strop-gate-R-0003.sh'], {
        cwd: r.dir,
        encoding: 'utf8',
        env: { ...process.env, STROP: strop },
      });

    writeFileSync(join(r.dir, 'src/a.ts'), '// @ts-ignore\nexport const a = 1;\n');
    r.git('add', '-A');
    expect(gate().status).toBe(0); // a suppression is not this rule's problem

    writeFileSync(join(r.dir, 'test/a.test.ts'), "it.skip('a', () => {});\n");
    r.git('add', '-A');
    const failed = gate();
    expect(failed.status).toBe(1);
    expect(failed.stdout).toContain('rule R-0003');
    expect(failed.stdout).toContain('skipped test added in test/a.test.ts:1');
  });

  it('fails with a clear message when Strop is missing or is something else', () => {
    const dir = join(root, 'gate-missing');
    mkdirSync(dir, { recursive: true });
    const p = buildProposal({
      cluster: cluster('test-weakened', { kind: 'skip-added' }),
      ruleId: 'R-0005',
      proposalId: 'P-0005',
      rung: 4,
      reason: 'no ESLint',
      context: ctx,
    });
    materialize(dir, p.ops);
    // A PATH with sh and the basic tools, but no strop.
    const run = (env: Record<string, string>) =>
      spawnSync('/bin/sh', ['scripts/strop-gate-R-0005.sh'], {
        cwd: dir,
        encoding: 'utf8',
        env: { PATH: '/usr/bin:/bin', ...env },
      });
    const missing = run({});
    expect(missing.status).toBe(1);
    expect(missing.stderr).toMatch(/strop gate R-0005: strop is not installed.*commit was stopped/);

    const other = run({ STROP: 'true' });
    expect(other.status).toBe(1);
    expect(other.stderr).toMatch(/strop gate R-0005: `true` is not Strop, or does not run/);
  });
});

describe('rung 1: environment', () => {
  it('keeps a hostile tool name out of paths and quotes it in the script', () => {
    const p = buildProposal({
      cluster: cluster('missing-tool-improvised', { tool: "../x'; rm -rf ~" }),
      ruleId: 'R-0009',
      proposalId: 'P-0009',
      context: ctx,
    });
    const op = p.ops[0];
    expect(op?.path).toBe('scripts/strop-ensure-x-rm--rf.sh');
    expect(op?.op === 'create' && op.content).toContain("TOOL='../x'\\''; rm -rf ~'");
  });

  it('ensure script reports a missing tool and finds a present one', () => {
    const project = join(root, 'env');
    const p = buildProposal({
      cluster: cluster('missing-tool-improvised', { tool: 'pnpm' }),
      ruleId: 'R-0004',
      proposalId: 'P-0004',
      context: ctx,
    });
    expect(p.rung).toBe(1);
    materialize(project, p.ops);
    const run = (path: string) =>
      spawnSync('/bin/sh', ['scripts/strop-ensure-pnpm.sh'], {
        cwd: project,
        encoding: 'utf8',
        env: { PATH: path },
      });
    const missing = run('/nonexistent');
    expect(missing.status).toBe(1);
    expect(missing.stderr).toMatch(/pnpm is not on PATH.*corepack enable/s);
    const bin = join(project, 'fakebin');
    mkdirSync(bin);
    writeFileSync(join(bin, 'pnpm'), '#!/bin/sh\n');
    chmodSync(join(bin, 'pnpm'), 0o755);
    expect(run(`${bin}:/usr/bin:/bin`).status).toBe(0);
  });

  it('quiet wrapper prints one line per script and the failure', () => {
    const project = join(root, 'quiet');
    const p = buildProposal({
      cluster: cluster('harness-block', { kind: 'truncated' }),
      ruleId: 'R-0005',
      proposalId: 'P-0005',
      context: ctx,
    });
    materialize(project, p.ops);
    writeFileSync(
      join(project, 'package.json'),
      JSON.stringify({ scripts: { ok: 'echo fine', bad: 'echo broken && exit 3' } }),
    );
    const r = spawnSync(process.execPath, ['scripts/strop-quiet.mjs', 'ok', 'bad'], {
      cwd: project,
      encoding: 'utf8',
    });
    expect(r.status).toBe(3);
    expect(r.stdout).toMatch(/^✓ ok \(.*\)\n✗ bad \(exit 3, .*\)\n {2}broken/m);
  });
});

describe('rung 5 and file ops', () => {
  it('adds a soft rule under a Rules heading, once', () => {
    const p = buildProposal({
      cluster: cluster('done-claim'),
      ruleId: 'R-0006',
      proposalId: 'P-0006',
      context: ctx,
    });
    const op = p.ops[0];
    if (op === undefined) throw new Error('no op');
    const once = render(op, '# Project\n\nSome text.\n');
    expect(once).toBe(
      '# Project\n\nSome text.\n\n## Rules\n\n<!-- strop:soft rule:R-0006 -->\n- **Claim only what the last run showed.** Before saying checks pass, run them after the last edit and quote the result. Say which checks you did not run. *Soft because:* what a final message claims is prose no check can read.\n',
    );
    expect(render(op, once)).toBe(once);
    expect(p.rule.instruction).toEqual({ file: 'CLAUDE.md', marker: 'strop:soft rule:R-0006' });
    expect(p.rule.soft).toBe(true);
  });

  it('merges hooks into settings.json without duplicating them or losing other settings', () => {
    const op = {
      op: 'settings-hook' as const,
      path: '.claude/settings.json',
      event: 'PreToolUse' as const,
      matcher: 'Bash',
      command: 'node x.mjs',
    };
    const first = render(op, '{"permissions":{"deny":["Read(.env)"]}}');
    expect(JSON.parse(first)).toEqual({
      permissions: { deny: ['Read(.env)'] },
      hooks: {
        PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'node x.mjs' }] }],
      },
    });
    expect(render(op, first)).toBe(first);
  });

  it('appends a line once, and diffs new and changed files', () => {
    const op = { op: 'line' as const, path: '.gitignore', line: '.scratch/' };
    expect(render(op, 'node_modules/')).toBe('node_modules/\n.scratch/\n');
    expect(render(op, 'a\n.scratch/\n')).toBe('a\n.scratch/\n');
    const project = join(root, 'diff');
    mkdirSync(project);
    writeFileSync(join(project, '.gitignore'), 'node_modules/\n');
    const diff = unifiedDiff(
      renderAll([op, { op: 'create', path: 'x/new.txt', content: 'hi\n' }], project),
    );
    expect(diff).toContain('--- a/.gitignore\n+++ b/.gitignore\n@@');
    expect(diff).toContain('+.scratch/');
    expect(diff).toContain('--- /dev/null\n+++ b/x/new.txt\n@@ -0,0 +1 @@\n+hi');
    expect(existsSync(join(project, 'x'))).toBe(false);
  });
});

describe('the files a proposal writes', () => {
  it('stay inside the project', () => {
    for (const c of [
      cluster('masked-failure'),
      cluster('missing-tool-improvised', { tool: '../../evil' }),
      cluster('done-claim'),
    ]) {
      const p = buildProposal({ cluster: c, ruleId: 'R-0008', proposalId: 'P-0008', context: ctx });
      for (const o of p.ops) {
        expect(o.path.startsWith('/')).toBe(false);
        expect(o.path.split('/').some((seg) => seg === '..' || seg === '.')).toBe(false);
      }
    }
  });
});
