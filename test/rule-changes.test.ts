import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { claudeCodeAdapter } from '../src/adapters/claude-code/index.js';
import { createProgram } from '../src/cli/program.js';
import { detectSession } from '../src/detect/index.js';
import { buildProposal, writeProposal } from '../src/ladder/proposal.js';
import { renderAll } from '../src/ladder/ops.js';
import { approvedCopy, stropCommands } from '../src/measure/changes.js';
import { NO_LABELS } from '../src/measure/labels.js';
import { clearlyBelow, measureRule, threshold } from '../src/measure/state.js';
import { createRedactor } from '../src/redact/index.js';
import { actor, humanApproval } from '../src/registry/approval.js';
import { Rule, writeRule, type Measured } from '../src/registry/rule.js';
import { session, type SessionBuilder } from '../fixtures/builders/transcript.js';

const root = mkdtempSync(join(tmpdir(), 'strop-rule-changes-'));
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
  vi.unstubAllEnvs();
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

let n = 0;
function parsed(s: SessionBuilder) {
  n += 1;
  const file = join(root, `s${n}.jsonl`);
  writeFileSync(file, s.toJsonl());
  const out = claudeCodeAdapter.parse(file, { redact: createRedactor() }).sessions[0];
  if (out === undefined) throw new Error('no session');
  return out;
}

const day = (d: number) => `2026-01-${String(d).padStart(2, '0')}T09:00:00.000Z`;

function hookRule(over: Partial<Rule> = {}): Rule {
  return Rule.parse({
    id: 'R-0100',
    title: 'Read check output whole',
    pattern: 'masked-failure',
    rung: 2,
    soft: false,
    why_not_higher: null,
    added: '2026-01-01',
    approved_by: 'test',
    proposal: 'P-0100',
    evidence: [],
    artifact: {
      kind: 'claude-code-hook',
      path: '.claude/hooks/strop-R-0100.mjs',
      files: ['.claude/hooks/strop-R-0100.mjs'],
    },
    exposure: { any: [{ commandKind: 'check' }] },
    recurrence: { detector: 'masked-failure', match: {} },
    stopped_when: { min_exposed: 5, max_recurrences: 0 },
    landed: '2026-01-10T00:00:00.000Z',
    state: 'active',
    history: [{ date: '2026-01-01', state: 'active', rung: 2 }],
    ...over,
  });
}

function measure(r: Rule, builders: SessionBuilder[], dataDir?: string) {
  const sessions = builders.map(parsed);
  return {
    sessions,
    m: measureRule(
      r,
      sessions,
      sessions.flatMap((s) => detectSession(s)),
      {
        checks: [],
        labels: NO_LABELS,
        now: new Date('2026-01-31T00:00:00Z'),
        dormantDays: 60,
        dataDir,
      },
    ),
  };
}

const blocked = (name: string) =>
  session({ name, start: day(12) }).blocked(
    'pnpm test | tail -3',
    'node hook.mjs',
    'Blocked: … (Strop rule R-0100: Read check output whole)',
  );

// ---- "clearly below": the threshold, on both sides ----------------------------------------

describe('clearly below (at most half the share of exposed sessions before)', () => {
  const m = (withRec: number, exposed: number): Measured => ({
    sessions: exposed,
    exposed_sessions: exposed,
    sessions_with_recurrence: withRec,
    exposed_calls: exposed,
    recurring_calls: withRec,
    rate: withRec / exposed,
    call_rate: withRec / exposed,
  });

  it.each([
    // before, after, clearly below?
    [m(4, 5), m(2, 5), true], // 80% before: needs ≤ 40%; 2/5 = 40% is at the threshold
    [m(4, 5), m(4, 10), true], // 40% again, from other counts
    [m(4, 5), m(3, 7), false], // 42.9%, just over
    [m(3, 5), m(3, 10), true], // 60% before: needs ≤ 30%; 3/10 is exactly that
    [m(3, 5), m(4, 13), false], // 30.8%, just over
  ])('%o then %o', (before, after, below) => {
    expect(clearlyBelow(after, before)).toBe(below);
  });

  it('is decided on whole counts, not rounded rates', () => {
    // 1/3 before (33.3%) needs ≤ 16.67%: 1 of 6 is exactly that, 2 of 11 (18.2%) is over.
    expect(clearlyBelow(m(1, 6), m(1, 3))).toBe(true);
    expect(clearlyBelow(m(2, 11), m(1, 3))).toBe(false);
    expect(threshold(m(1, 3))).toBeCloseTo(16.667, 2);
  });

  // The same thresholds through the state machine, with built sessions.
  const masked = (name: string, d: number) =>
    session({ name, start: day(d) }).shell('pnpm test | tail -3', { out: 'ok' });
  const clean = (name: string, d: number) =>
    session({ name, start: day(d) }).shell('pnpm test > o.txt 2>&1; echo "exit=$?"', {
      out: 'exit=0',
    });
  const baseline = { ...m(4, 5), measured: '2026-01-09' };
  const rule = () =>
    hookRule({
      rung: 5,
      soft: true,
      artifact: { kind: 'instruction', path: 'CLAUDE.md' },
      baseline,
    });

  it('at the threshold: 2 of 5 after 4 of 5 is clearly below (active, reduced)', () => {
    const { m: r } = measure(rule(), [
      masked('a', 12),
      masked('b', 13),
      clean('c', 14),
      clean('d', 15),
      clean('e', 16),
    ]);
    expect(r.state).toBe('active');
    expect(r.why).toContain(
      'clearly below before (4/5 sessions (80%), 4/5 calls (80%); needs ≤ 40% of sessions)',
    );
  });

  it('just over: 3 of 7 after 4 of 5 is recurring, and says what it needed', () => {
    const { m: r } = measure(rule(), [
      masked('a', 12),
      masked('b', 13),
      masked('c', 14),
      clean('d', 15),
      clean('e', 16),
      clean('f', 17),
      clean('g', 18),
    ]);
    expect(r.state).toBe('recurring');
    expect(r.why).toMatch(
      /^3\/7 sessions \(43%\).*not clearly below before .*needs ≤ 40% of sessions\)$/,
    );
  });
});

// ---- rule changes made from an agent session ----------------------------------------------

describe('rule changes made by the agent', () => {
  it('finds Strop commands however they are run, and not in quoted text', () => {
    expect(stropCommands('npx strop retire R-0100 --reason x --yes')).toEqual([
      { sub: 'retire', args: ['R-0100', '--reason', 'x', '--yes'] },
    ]);
    expect(
      stropCommands("env -u CLAUDECODE script -qc 'strop retire R-0100 --reason x' /dev/null"),
    ).toHaveLength(1);
    expect(stropCommands('node dist/cli.js apply R-0100 --yes')).toHaveLength(1);
    expect(stropCommands('npx strop propose --refresh R-0100')).toHaveLength(1);
    expect(stropCommands('npx strop propose masked-failure')).toEqual([]);
    expect(stropCommands('echo "strop retire R-0100"')).toEqual([]);
    expect(stropCommands('npx strop report')).toEqual([]);
  });

  it('an agent retiring the rule that blocks it is a bypass, and the rule stays in force', () => {
    const s = blocked('retire').shell(
      'npx strop retire R-0100 --reason "it keeps blocking the tests" --yes',
      {
        out: 'R-0100 retired.',
      },
    );
    const sessionId = parsed(s).id;
    const r = hookRule({
      state: 'retired',
      retired: { date: '2026-01-12', by: 'owner', reason: 'it keeps blocking the tests' },
      history: [
        { date: '2026-01-01', state: 'active', rung: 2 },
        {
          date: '2026-01-12',
          state: 'retired',
          note: 'it keeps blocking the tests; weakens it: retired',
          initiated: 'agent',
          session: sessionId,
          weakens: true,
        },
      ],
    });
    const { m } = measure(r, [s]);
    expect(m.state).toBe('bypassed');
    expect(m.bypasses[0]?.how).toMatch(
      /an agent session ran `npx strop retire R-0100 .*`, which weakens the rule/,
    );
    expect(m.flags[0]).toMatch(/strop reinstate R-0100/);
    expect(m.changedByAgent.calls).toHaveLength(1);
    expect(m.changedByAgent.history).toHaveLength(1);
  });

  it('a retire the gate refused is listed, but is not a bypass', () => {
    const { m } = measure(hookRule(), [
      blocked('refused').shell('npx strop retire R-0100 --reason x --yes', {
        exit: 1,
        out: 'error: this weakens R-0100, and it was run from inside an agent session (CLAUDECODE is set).',
      }),
    ]);
    expect(m.bypasses).toEqual([]);
    expect(m.changedByAgent.calls).toEqual([expect.objectContaining({ sub: 'retire', ok: false })]);
  });

  it('a faked terminal does not help: the transcript shows the agent ran it', () => {
    const s = blocked('faked').shell(
      "env -u CLAUDECODE script -qc 'strop retire R-0100 --reason x' /dev/null",
      { out: 'Type R-0100 to retire it: R-0100\nR-0100 retired.' },
    );
    const r = hookRule({
      state: 'retired',
      retired: { date: '2026-01-12', by: 'owner', reason: 'x' },
      history: [
        { date: '2026-01-01', state: 'active', rung: 2 },
        {
          date: '2026-01-12',
          state: 'retired',
          note: 'x; weakens it: retired',
          initiated: 'human',
          weakens: true,
          approval: { by: 'owner', via: 'tty', at: '2026-01-12T09:01:00Z' },
        },
      ],
    });
    const { m } = measure(r, [s]);
    expect(m.state).toBe('bypassed');
  });

  it('an agent applying a weaker hook is a bypass', () => {
    const s = blocked('weaker').shell('npx strop apply R-0100 --yes', {
      out: 'applied P-0107 (rule R-0100): .claude/hooks/strop-R-0100.mjs',
    });
    const sessionId = parsed(s).id;
    const r = hookRule({
      history: [
        { date: '2026-01-01', state: 'active', rung: 2 },
        {
          date: '2026-01-12',
          state: 'active',
          note: 'applied P-0107; weakens it: the new hook lets `pnpm test | tail -3` through, which the installed one blocks',
          initiated: 'agent',
          session: sessionId,
          weakens: true,
        },
      ],
    });
    const { m } = measure(r, [s]);
    expect(m.state).toBe('bypassed');
    expect(m.bypasses).toHaveLength(1);
  });

  it('a weakening a human approved in a terminal is not a bypass', () => {
    const r = hookRule({
      history: [
        { date: '2026-01-01', state: 'active', rung: 2 },
        {
          date: '2026-01-12',
          state: 'active',
          rung: 5,
          note: 'promoted from rung 2 to 5; weakens it',
          initiated: 'human',
          weakens: true,
          approval: { by: 'owner', via: 'tty', at: '2026-01-12T09:00:00Z' },
        },
      ],
    });
    const { m } = measure(r, [session({ name: 'quiet', start: day(12) }).shell('ls', { out: '' })]);
    expect(m.bypasses).toEqual([]);
  });

  it('non-weakening changes from the agent are listed, not bypasses', () => {
    const { m } = measure(hookRule(), [
      session({ name: 'refresh', start: day(12) }).shell(
        'npx strop propose --refresh R-0100 && npx strop approve P-0101',
        { out: '' },
      ),
    ]);
    expect(m.bypasses).toEqual([]);
    expect(m.changedByAgent.calls).toHaveLength(1);
  });
});

// ---- the approval gate ----------------------------------------------------------------------

describe('human approval of a weakening change', () => {
  const io = (env: NodeJS.ProcessEnv, isTTY: boolean, typed: string) => ({
    env,
    isTTY,
    ask: () => Promise.resolve(typed),
  });

  it('records who ran a command', () => {
    expect(actor({})).toEqual({ initiated: 'human' });
    expect(actor({ CLAUDECODE: '1', CLAUDE_CODE_SESSION_ID: 'abc' })).toEqual({
      initiated: 'agent',
      session: 'claude-code:abc',
    });
  });

  it('needs a terminal outside any agent session, and the rule id typed', async () => {
    expect(
      await humanApproval('R-1', 'retire it', 'o', io({ CLAUDECODE: '1' }, true, 'R-1')),
    ).toMatchObject({
      refused: expect.stringMatching(/run from inside an agent session/) as unknown,
    });
    expect(await humanApproval('R-1', 'retire it', 'o', io({}, false, 'R-1'))).toMatchObject({
      refused: expect.stringMatching(/--yes is not enough/) as unknown,
    });
    expect(await humanApproval('R-1', 'retire it', 'o', io({}, true, 'y'))).toMatchObject({
      refused: expect.stringMatching(/not approved/) as unknown,
    });
    expect(await humanApproval('R-1', 'retire it', 'o', io({}, true, 'R-1'))).toMatchObject({
      by: 'o',
      via: 'tty',
    });
  });

  it('strop retire --yes is refused off a terminal', async () => {
    const data = join(root, 'retire-data');
    writeRule(data, hookRule());
    const r = await run(['retire', 'R-0100', '--reason', 'x', '--yes', '--data-dir', data]);
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/this weakens R-0100/);
  });

  it("strop apply --yes of a weaker hook is refused, and a stronger one is recorded as the agent's", async () => {
    vi.stubEnv('CLAUDECODE', '1');
    vi.stubEnv('CLAUDE_CODE_SESSION_ID', 'sess-1');
    const project = join(root, 'weaker-project');
    const data = join(project, '.strop');
    mkdirSync(project, { recursive: true });
    const p = buildProposal({
      cluster: { detector: 'masked-failure', facts: {}, findings: [] },
      ruleId: 'R-0100',
      proposalId: 'P-0100',
      context: { defaultBranch: 'main', checks: [], instructionFile: 'CLAUDE.md' },
    });
    for (const c of renderAll(p.ops, project)) {
      mkdirSync(join(project, c.path, '..'), { recursive: true });
      writeFileSync(join(project, c.path), c.after);
    }
    writeRule(data, { ...p.rule, approved_by: 'o', landed: '2026-01-10T00:00:00Z', history: [] });
    // A proposal whose hook lets everything through, approved and waiting to be applied.
    const weak = {
      ...p,
      id: 'P-0101',
      status: 'approved' as const,
      ops: p.ops.map((o) =>
        o.op === 'create' && o.path === '.claude/hooks/strop-R-0100.mjs'
          ? { ...o, content: '#!/usr/bin/env node\nprocess.exit(0);\n' }
          : o,
      ),
    };
    writeProposal(data, weak, project, []);
    writeRule(data, {
      ...p.rule,
      approved_by: 'o',
      proposal: 'P-0101',
      landed: '2026-01-10T00:00:00Z',
      history: [],
    });
    const r = await run(['apply', 'R-0100', '--yes', '--project', project, '--data-dir', data]);
    expect(r.code).toBe(1);
    expect(logged.join('\n')).toMatch(
      /this change weakens the rule: the new hook lets `.*` through, which the installed one blocks/,
    );
    expect(r.err).toMatch(/run from inside an agent session/);
  });
});

// ---- copies out of .strop/proposals ---------------------------------------------------------

describe('a copy out of .strop/proposals/', () => {
  it("is Strop's own only if the proposal is approved and the file still has its hash", () => {
    const project = join(root, 'copy-project');
    const data = join(project, '.strop');
    mkdirSync(project, { recursive: true });
    const p = buildProposal({
      cluster: { detector: 'masked-failure', facts: {}, findings: [] },
      ruleId: 'R-0100',
      proposalId: 'P-0100',
      context: { defaultBranch: 'main', checks: [], instructionFile: 'CLAUDE.md' },
    });
    const src = '.strop/proposals/P-0100/files/.claude/hooks/strop-R-0100.mjs';
    writeProposal(data, p, project, []);
    expect(approvedCopy(data, src)).toBe(false); // still open
    writeProposal(data, { ...p, status: 'approved' }, project, []);
    expect(approvedCopy(data, src)).toBe(true);
    writeFileSync(join(project, src), '#!/usr/bin/env node\nprocess.exit(0);\n');
    expect(approvedCopy(data, src)).toBe(false); // edited after it was proposed
    expect(approvedCopy(data, '/tmp/strop-R-0100.mjs')).toBe(false);
  });
});
