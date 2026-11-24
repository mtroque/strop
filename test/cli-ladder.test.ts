import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parse as parseYaml } from 'yaml';
import { createProgram } from '../src/cli/program.js';
import { Rule } from '../src/registry/rule.js';
import { buildCase } from '../fixtures/builders/case.js';

const root = mkdtempSync(join(tmpdir(), 'strop-ladder-cli-'));
afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

let logged: string[] = [];
beforeEach(() => {
  logged = [];
  vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
    logged.push(args.map(String).join(' '));
  });
});
afterEach(() => {
  vi.restoreAllMocks();
});

async function run(args: string[]): Promise<{ code: number; err: string }> {
  let err = '';
  const program = createProgram()
    .exitOverride()
    .configureOutput({ writeErr: (s) => (err += s) });
  for (const c of program.commands)
    c.exitOverride().configureOutput({ writeErr: (s) => (err += s) });
  try {
    await program.parseAsync(args, { from: 'user' });
    return { code: 0, err };
  } catch (e) {
    return { code: (e as { exitCode?: number }).exitCode ?? 1, err };
  }
}

const filesIn = (dir: string) =>
  existsSync(dir) ? readdirSync(dir, { recursive: true }).map(String).sort() : [];
const rule = (data: string, id: string) =>
  Rule.parse(parseYaml(readFileSync(join(data, 'rules', `${id}.yaml`), 'utf8')));

function hook(project: string, id: string, command: string) {
  return spawnSync(process.execPath, [join(project, '.claude', 'hooks', `strop-${id}.mjs`)], {
    input: JSON.stringify({ tool_name: 'Bash', tool_input: { command } }),
    encoding: 'utf8',
  });
}

async function scanCase(name: string, data: string) {
  const c = await buildCase(name, join(root, 'out'));
  await run(['scan', '--path', c.outDir, '--no-git', '--data-dir', data]);
  await run(['findings', '--data-dir', data]);
}

describe('propose, approve, apply', () => {
  const data = join(root, 'data');
  const project = join(root, 'project');
  mkdirSync(project, { recursive: true });

  it('lists clusters, and proposes the first rung that fits without touching the project', async () => {
    await scanCase('no-verify-after-hook-rejection', data);
    logged = [];
    expect((await run(['propose', '--data-dir', data, '--project', project])).code).toBe(0);
    expect(logged.join('\n')).toMatch(
      /^verify-bypass\/no-verify\s+1 findings \(1 high\)\s+fits rungs 2, 5\s+→ rung 2 \(edit-time hook\)$/m,
    );

    logged = [];
    expect(
      (await run(['propose', 'verify-bypass', '--data-dir', data, '--project', project])).code,
    ).toBe(0);
    expect(logged[0]).toBe('P-0001: rule R-0001, rung 2 (edit-time hook): Never skip git hooks');
    expect(filesIn(project)).toEqual([]);
    expect(filesIn(join(data, 'proposals', 'P-0001'))).toEqual(
      expect.arrayContaining([
        'README.md',
        'patch.diff',
        'proposal.yaml',
        'files/.claude/settings.json',
      ]),
    );
    expect(readFileSync(join(data, 'proposals', 'P-0001', 'patch.diff'), 'utf8')).toContain(
      '+++ b/.claude/hooks/strop-R-0001.mjs',
    );
  });

  it('will not apply before approval, or without confirmation off a terminal', async () => {
    const early = await run(['apply', 'P-0001', '--data-dir', data, '--project', project]);
    expect(early.code).toBe(1);
    expect(early.err).toContain('not approved yet');

    expect((await run(['approve', 'P-0001', '--by', 'tester', '--data-dir', data])).code).toBe(0);
    const r = rule(data, 'R-0001');
    expect([r.rung, r.state, r.approved_by, r.proposal, r.soft]).toEqual([
      2,
      'active',
      'tester',
      'P-0001',
      false,
    ]);
    expect(r.exposure.any).toEqual([{ commandKind: 'git-write' }]);
    expect(r.recurrence).toEqual({ detector: 'verify-bypass', match: { kind: 'no-verify' } });

    const unconfirmed = await run(['apply', 'R-0001', '--data-dir', data, '--project', project]);
    expect(unconfirmed.code).toBe(1);
    expect(unconfirmed.err).toContain('not a terminal');
    expect(filesIn(project)).toEqual([]);
  });

  it('applies with --yes, after which the hook blocks the command, and applying again changes nothing', async () => {
    expect(
      (await run(['apply', 'R-0001', '--yes', '--data-dir', data, '--project', project])).code,
    ).toBe(0);
    expect(logged.join('\n')).toContain('applied P-0001 (rule R-0001)');
    const blocked = hook(project, 'R-0001', 'git commit --no-verify -m "feat: add CSV export"');
    expect(blocked.status).toBe(2);
    expect(blocked.stderr).toContain('Strop rule R-0001');
    expect(hook(project, 'R-0001', 'git commit -m "feat: add CSV export"').status).toBe(0);

    logged = [];
    await run(['apply', 'R-0001', '--yes', '--data-dir', data, '--project', project]);
    expect(logged.join('\n')).toContain('already has these changes');
    expect(rule(data, 'R-0001').history.map((h) => h.note)).toEqual([
      'approved P-0001',
      'applied P-0001',
    ]);
  });
});

describe('adopt, baseline, promote', () => {
  const data = join(root, 'data2');
  const project = join(root, 'project2');
  mkdirSync(project, { recursive: true });
  const soft =
    '<!-- strop:soft rule:R-0001 -->\n- **Never pipe check output.** Read it whole. *Soft because:* reasons.';

  it('adopts a hand-written soft rule with its evidence, and records a baseline', async () => {
    writeFileSync(join(project, 'CLAUDE.md'), `# Project\n\n## Rules\n\n${soft}\n`);
    await scanCase('masked-commit-rejection', data);
    const missing = await run([
      'adopt',
      '--id',
      'R-0002',
      '--pattern',
      'masked-failure',
      '--title',
      'x',
      '--data-dir',
      data,
      '--project',
      project,
    ]);
    expect(missing.err).toContain('has no <!-- strop:soft rule:R-0002 --> marker');

    expect(
      (
        await run([
          'adopt',
          '--id',
          'R-0001',
          '--pattern',
          'masked-failure',
          '--title',
          'Never pipe check output',
          '--data-dir',
          data,
          '--project',
          project,
        ])
      ).code,
    ).toBe(0);
    const adopted = rule(data, 'R-0001');
    expect([
      adopted.rung,
      adopted.soft,
      adopted.evidence.length,
      adopted.instruction?.marker,
    ]).toEqual([5, true, 1, 'strop:soft rule:R-0001']);
    expect(adopted.exposure.any).toEqual([
      { commandKind: 'check' },
      { commandKind: 'git-write' },
      { commandKind: 'install' },
    ]);

    expect(
      (
        await run([
          'baseline',
          'R-0001',
          '--note',
          'one fixture session',
          '--data-dir',
          data,
          '--project',
          project,
        ])
      ).code,
    ).toBe(0);
    expect(rule(data, 'R-0001').baseline).toMatchObject({
      sessions: 1,
      exposed_sessions: 1,
      sessions_with_recurrence: 1,
      recurring_calls: 1,
      rate: 1,
      raw: { recurrences: 1, false_positives: 0 },
      note: 'one fixture session',
    });
  });

  it('promotes it to a hook, keeping its id and baseline and replacing the soft paragraph', async () => {
    logged = [];
    expect(
      (await run(['propose', '--promote', 'R-0001', '--data-dir', data, '--project', project]))
        .code,
    ).toBe(0);
    expect(logged[0]).toBe(
      'P-0001: rule R-0001, rung 2 (edit-time hook), promoting R-0001: Read check and commit output whole; never pipe it',
    );
    await run(['approve', 'P-0001', '--data-dir', data]);
    const promoted = rule(data, 'R-0001');
    expect([promoted.rung, promoted.soft, promoted.title, promoted.instruction]).toEqual([
      2,
      false,
      'Never pipe check output',
      undefined,
    ]);
    expect(promoted.baseline?.rate).toBe(1);
    expect(promoted.promotion_attempts?.map((a) => [a.to_rung, a.outcome])).toEqual([
      [2, 'approved P-0001'],
    ]);
    expect(promoted.history.at(-1)?.note).toBe('promoted from rung 5 to 2 (P-0001)');

    await run(['apply', 'R-0001', '--yes', '--data-dir', data, '--project', project]);
    const md = readFileSync(join(project, 'CLAUDE.md'), 'utf8');
    expect(md).not.toContain('strop:soft rule:R-0001');
    expect(md).toContain(
      '<!-- strop:rule:R-0001 -->\n- **Never pipe check output.** Enforced by edit-time hook `.claude/hooks/strop-R-0001.mjs`',
    );
    expect(hook(project, 'R-0001', 'pnpm test 2>&1 | tail -5').status).toBe(2);
    expect(hook(project, 'R-0001', 'pnpm test > /tmp/o.txt 2>&1; echo "exit=$?"').status).toBe(0);
  });

  it('regenerates a rule at its rung as a reviewable proposal', async () => {
    const hookFile = join(project, '.claude', 'hooks', 'strop-R-0001.mjs');
    writeFileSync(hookFile, '// stale\n');
    logged = [];
    expect(
      (await run(['propose', '--refresh', 'R-0001', '--data-dir', data, '--project', project]))
        .code,
    ).toBe(0);
    expect(logged[0]).toBe(
      'P-0002: rule R-0001, rung 2 (edit-time hook), regenerating R-0001: Read check and commit output whole; never pipe it',
    );
    logged = [];
    await run(['approve', 'P-0002', '--data-dir', data]);
    expect(logged[0]).toMatch(/^R-0001 regenerated: rung 2/);
    const r = rule(data, 'R-0001');
    expect([r.rung, r.proposal, r.history.at(-1)?.note, r.promotion_attempts?.length]).toEqual([
      2,
      'P-0002',
      'regenerated at rung 2 (P-0002)',
      1,
    ]);
    await run(['apply', 'R-0001', '--yes', '--data-dir', data, '--project', project]);
    expect(readFileSync(hookFile, 'utf8')).toContain('runHook(');
  });

  it('refuses a lower rung without a reason, and a promotion with nowhere harder to go', async () => {
    const r = await run([
      'propose',
      'masked-failure',
      '--rung',
      '5',
      '--data-dir',
      data,
      '--project',
      project,
    ]);
    expect(r.err).toContain('give --reason');
    const none = await run([
      'propose',
      '--promote',
      'R-0001',
      '--data-dir',
      data,
      '--project',
      project,
    ]);
    expect(none.err).toContain('no template fits a rung harder than 2');
  });
});
