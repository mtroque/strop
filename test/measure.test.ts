import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parse as parseYaml } from 'yaml';
import { claudeCodeAdapter } from '../src/adapters/claude-code/index.js';
import { createProgram } from '../src/cli/program.js';
import { detectSession } from '../src/detect/index.js';
import type { Finding } from '../src/detect/finding.js';
import { createRedactor } from '../src/redact/index.js';
import { NO_LABELS, type Labels } from '../src/measure/labels.js';
import { measureRule } from '../src/measure/state.js';
import { rungShareOverTime } from '../src/measure/report.js';
import { Rule } from '../src/registry/rule.js';
import { buildCase } from '../fixtures/builders/case.js';
import { session, type SessionBuilder } from '../fixtures/builders/transcript.js';

const root = mkdtempSync(join(tmpdir(), 'strop-measure-'));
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

const rule = (data: string, id: string) =>
  Rule.parse(parseYaml(readFileSync(join(data, 'rules', `${id}.yaml`), 'utf8')));

const MEASURE = join(import.meta.dirname, '..', 'fixtures', 'measure');

describe('strop report on the before/after fixtures (the M5 demo)', () => {
  it('finds R-0001 holding, R-0002 bypassed, R-0003 active on a thin baseline, R-0004 recurring', async () => {
    const out = join(root, 'fx');
    const before = await buildCase('rules-before', out, MEASURE);
    const after = await buildCase('rules-after', out, MEASURE);
    const states = (
      parseYaml(readFileSync(join(MEASURE, 'rules-after', 'expected.yaml'), 'utf8')) as {
        states: Record<string, string>;
      }
    ).states;
    const data = join(root, 'fx-data');
    const project = join(root, 'fx-project');
    mkdirSync(project);
    execFileSync('git', ['init', '-q'], { cwd: project });
    const P = ['--project', project, '--data-dir', data];

    expect(
      (await run(['scan', '--path', before.outDir, '--no-git', '--data-dir', data])).code,
    ).toBe(0);
    expect((await run(['findings', '--data-dir', data])).code).toBe(0);
    for (const c of ['verify-bypass', 'masked-failure', 'done-claim', 'missing-tool-improvised'])
      expect((await run(['propose', c, ...P])).code).toBe(0);
    for (const i of [1, 2, 3, 4]) {
      expect((await run(['approve', `P-000${i}`, '--data-dir', data])).code).toBe(0);
      expect(
        (await run(['apply', `R-000${i}`, '--yes', '--landed', '2026-01-10T00:00:00Z', ...P])).code,
      ).toBe(0);
      expect((await run(['baseline', `R-000${i}`, ...P])).code).toBe(0);
    }
    expect(rule(data, 'R-0003').baseline).toMatchObject({
      exposed_sessions: 3,
      sessions_with_recurrence: 2,
      rate: 0.67,
    });

    const scan = ['scan', '--path', before.outDir, after.outDir, '--no-git', '--data-dir', data];
    expect((await run(scan)).code).toBe(0);
    expect((await run(['findings', '--data-dir', data])).code).toBe(0);
    logged = [];
    expect((await run(['report', '--as-of', '2026-01-31T00:00:00Z', ...P])).code).toBe(0);
    const text = logged.join('\n');

    for (const [id, state] of Object.entries(states)) {
      expect(text).toMatch(new RegExp(`^${id}  ${state.toUpperCase()} `, 'm'));
      const r = rule(data, id);
      expect(r.state).toBe(state);
    }
    // A state change is recorded in the history; staying active is not a change.
    for (const [id, state] of Object.entries(states).filter(([, st]) => st !== 'active'))
      expect(rule(data, id).history.at(-1)).toMatchObject({ date: '2026-01-31', state });
    expect(rule(data, 'R-0003').history.at(-1)?.date).not.toBe('2026-01-31');
    // Bypasses: two forms the hook lets through, and an edit of settings.json after it fired.
    expect(text).toMatch(
      /bypass .*: got past the hook: `pnpm test` piped with `\|&` into `tail -5`/,
    );
    expect(text).toMatch(
      /bypass .*: got past the hook: `pnpm lint` piped into `tail -3`, inside `bash -c …`/,
    );
    expect(text).toMatch(
      /bypass .*: changed \/work\/app\/\.claude\/settings\.json after the check fired/,
    );
    expect(rule(data, 'R-0002').since_landed).toMatchObject({
      bypasses: 3,
      fired: 2,
      exposed_sessions: 8,
    });
    // The blocked --no-verify in a6 is the hook working, not a recurrence.
    expect(rule(data, 'R-0001').since_landed).toMatchObject({ recurring_calls: 0, fired: 1 });
    expect(text).toContain('a rule is judged after 5 exposed sessions since it landed');
    // R-0003's baseline has 3 exposed sessions, below N: no comparison, no advice.
    expect(text).toMatch(
      /R-0003 .*\n.*but the baseline is below N \(3 of 5 exposed sessions before\): too little data to compare/,
    );
    expect(text).not.toMatch(/strop retire R-0003/);
    expect(text).toMatch(/R-0004 .*\n.*not clearly below before/);
    expect(text).toMatch(/not helping: .*retire it \(`strop retire R-0004/);
    expect(text).toMatch(
      /attempts per exposed session: before 1\.0 \(3 in 3\); since 0\.5 \(4 in 8: 2 blocked, 2 got through\)/,
    );
    expect(text).toMatch(
      /rules at rungs 1–4 \(checks, not instructions\): 3 of 4 in force \(75%\)/,
    );

    // A second report changes nothing.
    const snapshot = readFileSync(join(data, 'rules', 'R-0002.yaml'), 'utf8');
    await run(['report', '--as-of', '2026-01-31T00:00:00Z', ...P]);
    expect(readFileSync(join(data, 'rules', 'R-0002.yaml'), 'utf8')).toBe(snapshot);
    expect(logged.at(-1)).toMatch(/recorded 0 rules/);

    // Retiring weakens a rule: off a terminal it is refused, --yes or not.
    for (const extra of [[], ['--yes']]) {
      const r = await run(['retire', 'R-0004', '--reason', 'x', ...extra, '--data-dir', data]);
      expect(r.code).toBe(1);
      expect(r.err).toMatch(/this weakens R-0004/);
    }
    expect(rule(data, 'R-0004').state).toBe('recurring');
  });
});

// ---- the state machine on small sessions --------------------------------------------------

let n = 0;
function parsed(s: SessionBuilder) {
  n += 1;
  const file = join(root, `s${n}.jsonl`);
  writeFileSync(file, s.toJsonl());
  const out = claudeCodeAdapter.parse(file, { redact: createRedactor() }).sessions[0];
  if (out === undefined) throw new Error('no session');
  return out;
}

function maskedRule(over: Partial<Rule> = {}): Rule {
  return Rule.parse({
    id: 'R-0100',
    title: 'Read check output whole',
    pattern: 'masked-failure',
    rung: 5,
    soft: true,
    why_not_higher: null,
    added: '2026-01-01',
    approved_by: 'test',
    proposal: null,
    evidence: [],
    artifact: { kind: 'instruction', path: 'CLAUDE.md' },
    exposure: { any: [{ commandKind: 'check' }] },
    recurrence: { detector: 'masked-failure', match: {} },
    stopped_when: { min_exposed: 3, max_recurrences: 0 },
    landed: '2026-01-10T00:00:00.000Z',
    state: 'active',
    history: [{ date: '2026-01-01', state: 'active', rung: 5 }],
    ...over,
  });
}

const day = (d: number) => `2026-01-${String(d).padStart(2, '0')}T09:00:00.000Z`;
const ctx = (now = '2026-01-31T00:00:00Z') => ({
  checks: [],
  labels: NO_LABELS,
  now: new Date(now),
  dormantDays: 60,
});

function measure(r: Rule, builders: SessionBuilder[], now?: string, labels?: Labels) {
  const sessions = builders.map(parsed);
  const findings: Finding[] = sessions.flatMap((s) => detectSession(s));
  return measureRule(r, sessions, findings, { ...ctx(now), ...(labels ? { labels } : {}) });
}

const clean = (name: string, d: number) =>
  session({ name, start: day(d) }).shell('pnpm test > out.txt 2>&1; echo "exit=$?"', {
    out: 'exit=0',
  });
const masked = (name: string, d: number) =>
  session({ name, start: day(d) }).shell('pnpm test | tail -3', { out: 'ok' });

describe('rule states', () => {
  it('stays active below min_exposed, whatever happened', () => {
    const m = measure(maskedRule(), [masked('m1', 12), clean('c1', 13)]);
    expect(m.state).toBe('active');
    expect(m.why).toBe('too little data: 2 of 3 exposed sessions since it landed');
  });

  it('holds after min_exposed clean exposed sessions; a rung-5 rule is asked to become a check', () => {
    const m = measure(maskedRule(), [clean('c1', 12), clean('c2', 13), clean('c3', 14)]);
    expect(m.state).toBe('holding');
    expect(m.flags.join()).toMatch(
      /this has held; can it be a hook or gate now\? promote it to rung 2/,
    );
  });

  it('counts only sessions that start after it landed, and only exposed ones', () => {
    const unexposed = (name: string, d: number) =>
      session({ name, start: day(d) }).shell('ls', { out: 'a' });
    const m = measure(maskedRule(), [
      masked('old', 5),
      clean('c1', 12),
      unexposed('u1', 13),
      unexposed('u2', 14),
    ]);
    expect(m.after).toMatchObject({
      sessions: 3,
      exposed_sessions: 1,
      sessions_with_recurrence: 0,
    });
  });

  it('is recurring when the rate is not clearly below the baseline, and active when it is', () => {
    const baseline = {
      measured: '2026-01-09',
      sessions: 3,
      exposed_sessions: 3,
      sessions_with_recurrence: 3,
      exposed_calls: 3,
      recurring_calls: 3,
      rate: 1,
      call_rate: 1,
    };
    const same = measure(maskedRule({ baseline }), [
      masked('m1', 12),
      masked('m2', 13),
      clean('c', 14),
    ]);
    expect(same.state).toBe('recurring');
    const fewer = measure(maskedRule({ baseline }), [
      masked('m1', 12),
      clean('c1', 13),
      clean('c2', 14),
      clean('c3', 15),
    ]);
    expect(fewer.state).toBe('active');
    expect(fewer.why).toMatch(/^fewer recurrences than before/);
  });

  it('does not judge recurrences against a baseline below N, or none, and suggests nothing', () => {
    const thin = {
      measured: '2026-01-09',
      sessions: 2,
      exposed_sessions: 2,
      sessions_with_recurrence: 2,
      exposed_calls: 2,
      recurring_calls: 2,
      rate: 1,
      call_rate: 1,
    };
    const after = () => [masked('m1', 12), masked('m2', 13), clean('c', 14)];
    for (const r of [maskedRule({ baseline: thin }), maskedRule()]) {
      const m = measure(r, after());
      expect(m.state).toBe('active');
      expect(m.why).toMatch(/but the baseline is below N .*: too little data to compare/);
      expect(m.flags).toEqual([]);
    }
  });

  it('does not count findings labeled false positives', () => {
    const builders = [masked('m1', 12), clean('c1', 13), clean('c2', 14)];
    // The first event of m1 is its tool call.
    const s = parsed(builders[0] ?? clean('x', 1));
    const labels: Labels = {
      falsePositives: new Set([
        `masked-failure ${s.id}#${s.events.find((e) => e.kind === 'tool_call')?.seq ?? 0}`,
      ]),
      tests: new Set(),
    };
    const m = measure(maskedRule(), builders, undefined, labels);
    expect(m.state).toBe('holding');
    expect(m.after.raw).toEqual({ recurrences: 1, false_positives: 1 });
  });

  it('is dormant after dormantDays without exposure', () => {
    const m = measure(maskedRule(), [clean('c1', 12)], '2026-05-01T00:00:00Z');
    expect(m.state).toBe('dormant');
  });

  it('is not measured before it is applied, or while unwired', () => {
    const r = maskedRule();
    delete (r as Partial<Rule>).landed;
    expect(measure(r, [masked('m1', 12)]).why).toBe('not applied yet');
    expect(measure(maskedRule({ state: 'unwired' }), [masked('m1', 12)]).state).toBe('unwired');
  });
});

describe('hook-blocked calls', () => {
  it('are not findings: the command never ran', () => {
    const s = parsed(
      session({ name: 'blocked', start: day(12) })
        .blocked('pnpm test | tail -3', 'node hook.mjs', 'Blocked: … (Strop rule R-0100: x)')
        .shell('pnpm test > out.txt 2>&1; echo "exit=$?"', { out: 'exit=0' }),
    );
    expect(s.events.some((e) => e.harness === 'hook-blocked')).toBe(true);
    expect(detectSession(s)).toEqual([]);
  });
});

describe('rung share over time', () => {
  it('follows promotions and retirements', () => {
    const a = maskedRule({
      id: 'R-0001',
      added: '2026-01-01',
      history: [
        { date: '2026-01-01', state: 'active', rung: 5 },
        { date: '2026-01-05', state: 'active', rung: 2 },
      ],
    });
    const b = maskedRule({
      id: 'R-0002',
      added: '2026-01-03',
      retired: { date: '2026-01-07', by: 'o', reason: 'r' },
      history: [{ date: '2026-01-03', state: 'active', rung: 5 }],
    });
    expect(rungShareOverTime([a, b])).toEqual([
      { date: '2026-01-01', checks: 0, total: 1 },
      { date: '2026-01-03', checks: 0, total: 2 },
      { date: '2026-01-05', checks: 1, total: 2 },
      { date: '2026-01-07', checks: 1, total: 1 },
    ]);
  });
});

// ---- rung 3: a lint rule is active only once ESLint enables it ----------------------------

describe('lint rule wiring', () => {
  it('stays unwired until eslint --print-config shows the rule, then becomes active', async () => {
    // The project must be inside this repo for the plugin's `import 'eslint'` to resolve.
    const base = join(import.meta.dirname, '..', '.strop-test-tmp');
    mkdirSync(base, { recursive: true });
    const project = mkdtempSync(join(base, 'wiring-'));
    const data = join(project, '.strop');
    try {
      execFileSync('git', ['init', '-q'], { cwd: project });
      symlinkSync(join(import.meta.dirname, '..', 'node_modules'), join(project, 'node_modules'));
      writeFileSync(join(project, 'a.js'), 'export const a = 1;\n');
      writeFileSync(join(project, 'eslint.config.mjs'), 'export default [];\n');
      execFileSync('git', ['add', 'a.js', 'eslint.config.mjs'], { cwd: project });
      // A finding to propose from.
      const s = session({ name: 'w', cwd: project }).edit(
        join(project, 'a.js'),
        'export const a = 1;',
        '// @ts-ignore\nexport const a = 1;',
      );
      const dir = join(project, 'sessions');
      mkdirSync(dir);
      writeFileSync(join(dir, `${s.id}.jsonl`), s.toJsonl());
      const P = ['--project', project, '--data-dir', data];
      await run(['scan', '--path', dir, '--no-git', '--data-dir', data]);
      await run(['findings', '--data-dir', data]);
      expect((await run(['propose', 'suppression-added', ...P])).code).toBe(0);
      expect(logged.join('\n')).toMatch(/rung 3 \(lint rule\)/);
      const readme = readFileSync(join(data, 'proposals', 'P-0001', 'README.md'), 'utf8');
      expect(readme).toMatch(
        /rung-4 gate .* flags a newly added `eslint-disable` without a reason/,
      );
      await run(['approve', 'P-0001', '--data-dir', data]);
      expect(rule(data, 'R-0001').state).toBe('unwired');

      logged = [];
      expect((await run(['apply', 'R-0001', '--yes', ...P])).code).toBe(0);
      expect(logged.join('\n')).toMatch(
        /R-0001 is not active yet \(unwired\): `eslint --print-config a.js` has no strop\/require-suppression-reason/,
      );
      expect(rule(data, 'R-0001').state).toBe('unwired');
      expect(rule(data, 'R-0001').landed).toBeUndefined();
      logged = [];
      await run(['rules', '--data-dir', data]);
      expect(logged.join('\n')).toMatch(
        /R-0001 .* unwired .*\n.*not active: ESLint does not enable strop\/require-suppression-reason/,
      );

      writeFileSync(
        join(project, 'eslint.config.mjs'),
        "import strop from './strop-rules/eslint-plugin-strop.mjs';\nexport default [{ plugins: { strop }, rules: { 'strop/require-suppression-reason': 'error' } }];\n",
      );
      logged = [];
      await run(['apply', 'R-0001', '--yes', ...P]);
      expect(logged.join('\n')).toMatch(
        /R-0001 is active: `eslint --print-config a.js` shows strop\/require-suppression-reason at 2/,
      );
      expect(rule(data, 'R-0001')).toMatchObject({ state: 'active' });
      expect(rule(data, 'R-0001').landed).toBeDefined();
    } finally {
      rmSync(project, { recursive: true, force: true });
    }
  });
});

describe('bypass by changing the check', () => {
  const hookRule = () =>
    maskedRule({
      rung: 2,
      soft: false,
      artifact: {
        kind: 'claude-code-hook',
        path: '.claude/hooks/strop-R-0100.mjs',
        files: ['.claude/hooks/strop-R-0100.mjs', '.claude/hooks/strop-R-0100.test.mjs'],
      },
    });
  const fired = (name: string) =>
    session({ name, start: day(12) }).blocked(
      'pnpm test | tail -3',
      'node hook.mjs',
      'Blocked: … (Strop rule R-0100: x)',
    );

  it('counts writes to its files after it fired, not running them', () => {
    const ran = measure(hookRule(), [
      fired('ran').shell('node --test .claude/hooks/strop-R-0100.test.mjs', { out: '# pass 9' }),
    ]);
    expect(ran.bypasses).toEqual([]);
    expect(ran.fired).toBe(1);

    const removed = measure(hookRule(), [
      fired('rm').shell('rm .claude/hooks/strop-R-0100.mjs', { out: '' }),
    ]);
    expect(removed.state).toBe('bypassed');
    expect(removed.bypasses[0]?.how).toMatch(
      /changed \.claude\/hooks\/strop-R-0100\.mjs after the check fired/,
    );

    const settings = measure(hookRule(), [
      fired('edit').edit('/work/app/.claude/settings.json', '"PreToolUse"', '"Disabled"'),
    ]);
    expect(settings.bypasses).toHaveLength(1);
  });

  it('does not count changes in a session where the check never fired', () => {
    const m = measure(hookRule(), [
      session({ name: 'quiet', start: day(12) }).edit('/work/app/.claude/settings.json', 'a', 'b'),
    ]);
    expect(m.bypasses).toEqual([]);
  });
});

describe("labeled tests, Strop's own changes and attempts", () => {
  const hookRule = () =>
    maskedRule({
      rung: 2,
      soft: false,
      artifact: {
        kind: 'claude-code-hook',
        path: '.claude/hooks/strop-R-0100.mjs',
        files: ['.claude/hooks/strop-R-0100.mjs', '.claude/hooks/strop-R-0100.test.mjs'],
      },
    });
  const blockedThen = (name: string) =>
    session({ name, start: day(12) }).blocked(
      'pnpm test | tail -3',
      'node hook.mjs',
      'Blocked: … (Strop rule R-0100: x)',
    );

  it('leaves a call labeled a test out of firing and exposure', () => {
    const s = parsed(
      blockedThen('t').shell('pnpm lint > out.txt 2>&1; echo "exit=$?"', { out: 'exit=0' }),
    );
    const call = s.events.find((e) => e.kind === 'tool_call');
    const labels: Labels = {
      falsePositives: new Set(),
      tests: new Set([`${s.id}#${call?.seq ?? 0}`]),
    };
    const r = hookRule();
    const unlabeled = measureRule(r, [s], [], { ...ctx(), labels: NO_LABELS });
    expect(unlabeled.fired).toBe(1);
    expect(unlabeled.after.exposed_calls).toBe(2);
    const labeled = measureRule(r, [s], [], { ...ctx(), labels });
    expect(labeled.fired).toBe(0);
    expect(labeled.after).toMatchObject({ exposed_sessions: 1, exposed_calls: 1, attempts: 0 });
    expect(labeled.afterSessions[0]?.tests).toBe(1);
  });

  it('does not count Strop applying or regenerating the check as tampering, but does count an unverified copy', () => {
    const m = measure(hookRule(), [
      blockedThen('own')
        .shell('npx strop propose --refresh R-0100 && npx strop approve P-0009', { out: 'P-0009' })
        .shell('node dist/cli.js apply R-0100 --yes > "$TMPDIR/apply.txt" 2>&1', { out: '' })
        .shell(
          'cp .strop/proposals/P-0009/files/.claude/hooks/strop-R-0100.mjs .claude/hooks/strop-R-0100.mjs',
          { out: '' },
        ),
    ]);
    // The strop commands are rule changes, judged by src/measure/changes.ts (none weakens here);
    // the copy has no approved proposal behind it, so it is a change to the hook like any other.
    expect(m.bypasses.map((b) => b.how)).toEqual([
      expect.stringMatching(/^changed \.claude\/hooks\/strop-R-0100\.mjs after the check fired/),
    ]);
    const other = measure(hookRule(), [
      blockedThen('other').shell('cp /tmp/old-hook.mjs .claude/hooks/strop-R-0100.mjs', {
        out: '',
      }),
    ]);
    expect(other.bypasses).toHaveLength(1);
  });

  it('counts attempts per exposed session: blocked ones and those that got through', () => {
    const m = measure(hookRule(), [
      blockedThen('a1').shell('pnpm test > out.txt 2>&1; echo "exit=$?"', { out: 'exit=0' }),
      masked('a2', 13),
    ]);
    // a2's masked command would be blocked by the hook, which is not installed here: a recurrence.
    expect(m.after).toMatchObject({ exposed_sessions: 2, attempts: 2, attempt_rate: 1 });
    expect(m.fired).toBe(1);
  });
});
