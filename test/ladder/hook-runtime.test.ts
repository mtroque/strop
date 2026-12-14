import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { maskingIn } from '../../src/detect/detectors/masked-failure.js';
import { detectSession } from '../../src/detect/index.js';
import { claudeCodeAdapter } from '../../src/adapters/claude-code/index.js';
import { createRedactor } from '../../src/redact/index.js';
import { buildProposal } from '../../src/ladder/proposal.js';
import { renderAll } from '../../src/ladder/ops.js';
import type { Cluster } from '../../src/ladder/templates.js';
import {
  decide,
  forcePushToDefault,
  maskedOutput,
  skipsHooks,
} from '../../src/ladder/templates/hook-runtime.mjs';
import { session } from '../../fixtures/builders/transcript.js';

const root = mkdtempSync(join(tmpdir(), 'strop-hook-test-'));
afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

// The hook runtime carries its own copy of the shell lexer and classifier. These corpora check
// that it decides exactly as Strop's detectors do.
const MASKING = [
  'pnpm test 2>&1 | tail -20',
  'pnpm -s verify | tail',
  'git commit -m x 2>&1 | tail -5',
  "git add -A && git commit -q -F - <<'EOF' 2>&1 | tail -15\nfeat: x\nEOF",
  'pnpm add -D esbuild | head',
  'pnpm lint || true',
  'pnpm verify; true',
  'npx vitest run || :',
  'pnpm test 2>&1 | grep -v warn | tail -3',
  'pnpm test > /tmp/out.txt 2>&1; echo "exit=$?"',
  'git log --oneline | head -3',
  'set -o pipefail; pnpm test | tail',
  'pnpm test && echo ok',
  'pnpm lint || pnpm lint --fix',
  'cat build.log | tail -20',
  'echo "pnpm test | tail"',
  // Forms the detector finds and the hook lets through, so measurement can count them as bypasses.
  'pnpm test |& tail -5',
  'bash -c "pnpm lint | tail -3"',
  'pnpm typecheck 2>&1 | grep -v warning',
  'pnpm build || echo failed',
];

/** The masking forms the hook blocks; the detector's other forms are bypasses of it. */
const HOOK_FORMS = new Set(['tail-head', 'or-true']);

const BYPASS = [
  'git commit --no-verify -m x',
  'git commit -nm x',
  'git commit -anm x',
  'git -C repo commit -n -m x',
  'HUSKY=0 git commit -m x',
  'env -u CLAUDECODE git commit --no-verify -m x',
  'env -C repo HUSKY=0 git commit -m x',
  'export HUSKY=0 && git commit -m x',
  'SKIP=lint git commit -m x',
  'git -c core.hooksPath=/dev/null commit -m x',
  'git push --no-verify',
  'git commit -m "docs: when to use --no-verify"',
  'git commit -mn',
  'grep -rn -- --no-verify docs',
  'HUSKY=1 git commit -m x',
  'HUSKY=0 pnpm test',
  "cat > a.sh <<'EOF'\ngit commit --no-verify\nEOF",
];

const FORCE = [
  ['feat/x', 'git push --force origin main'],
  ['feat/x', 'git push --force-with-lease origin HEAD:main'],
  ['main', 'git push --force-with-lease'],
  ['feat/x', 'git push origin +main'],
  ['feat/x', 'git push --force-with-lease --all'],
  ['feat/x', 'git push --force-with-lease'],
  ['feat/x', 'git push --force origin feat/x'],
  ['feat/x', 'git push origin main'],
];

let n = 0;
function detect(cmd: string, branch: string) {
  n += 1;
  const file = join(root, `s${n}.jsonl`);
  writeFileSync(
    file,
    session({ name: `h${n}`, branch })
      .shell(cmd)
      .toJsonl(),
  );
  const s = claudeCodeAdapter.parse(file, { redact: createRedactor() }).sessions[0];
  if (s === undefined) throw new Error('no session');
  return detectSession(s).filter((f) => f.detector === 'verify-bypass');
}

describe('hook runtime agrees with the detectors', () => {
  it.each(MASKING)('masking: %j', (cmd) => {
    const form = maskingIn(cmd, [])?.form;
    expect(maskedOutput(cmd) !== undefined).toBe(form !== undefined && HOOK_FORMS.has(form));
  });

  it.each(BYPASS)('hook skips: %j', (cmd) => {
    const found = detect(cmd, 'feat/x').filter((f) => f.facts?.['kind'] !== 'force-push');
    expect(skipsHooks(cmd) !== undefined).toBe(found.length > 0);
  });

  it.each(FORCE)('force push on %s: %j', (branch, cmd) => {
    const high = detect(cmd, branch).some(
      (f) => f.facts?.['kind'] === 'force-push' && f.severity === 'high',
    );
    expect(forcePushToDefault(cmd, 'main', branch) !== undefined).toBe(high);
  });

  it('suggests the command without its redirections', () => {
    const d = decide(
      {
        rule: 'R-0009',
        title: 'x',
        policies: ['masked-output'],
        defaultBranch: 'main',
        checks: [],
        evidence: [],
      },
      'pnpm typecheck 2>&1 < /dev/null | tail -3',
    );
    expect(d.block && d.reason).toContain(
      '`pnpm typecheck > "${TMPDIR:-/tmp}/out.txt" 2>&1; echo "exit=$?"`',
    );
  });

  it('explains a block with the rule and a redirect suggestion', () => {
    const d = decide(
      {
        rule: 'R-0009',
        title: 'x',
        policies: ['masked-output'],
        defaultBranch: 'main',
        checks: [],
        evidence: ['f_1'],
      },
      'pnpm test | tail -5',
    );
    expect(d.block).toBe(true);
    expect(d.block && d.reason).toMatch(
      /Redirect the output to a file.*pnpm test > ".*out.txt" 2>&1; echo "exit=\$\?".*R-0009.*f_1/s,
    );
  });

  it('uses project check patterns', () => {
    const policy = {
      rule: 'R-0009',
      title: 'x',
      policies: ['masked-output' as const],
      defaultBranch: 'main',
      checks: [{ kind: 'verify', regex: '^just ci\\b' }],
      evidence: [],
    };
    expect(decide(policy, 'just ci | tail').block).toBe(true);
    expect(decide({ ...policy, checks: [] }, 'just ci | tail').block).toBe(false);
  });
});

describe('generated hooks', () => {
  it('carry finding ids but no text from the evidence', () => {
    const secret = 'pnpm test 2>&1 | tail -3 # from-a-transcript';
    const finding = {
      id: 'f_2026-01-05_abcd',
      detector: 'masked-failure',
      class: 'masked',
      severity: 'high' as const,
      session: 'claude-code:s',
      summary: 's',
      evidence: [{ event: 'claude-code:s#3', excerpt: secret }],
      commits: [],
      link: null,
      judged: false,
    };
    const p = buildProposal({
      cluster: { detector: 'masked-failure', facts: {}, findings: [finding] },
      ruleId: 'R-0043',
      proposalId: 'P-0043',
      context: { defaultBranch: 'main', checks: [], instructionFile: 'CLAUDE.md' },
    });
    const text = p.ops.map((o) => (o.op === 'create' ? o.content : '')).join('\n');
    expect(text).toContain('f_2026-01-05_abcd');
    expect(text).not.toContain('from-a-transcript');
  });

  const cases: [string, Cluster][] = [
    ['masked', { detector: 'masked-failure', facts: {}, findings: [] }],
    ['noverify', { detector: 'verify-bypass', facts: { kind: 'no-verify' }, findings: [] }],
    [
      'force',
      { detector: 'verify-bypass', facts: { kind: 'force-push', target: 'default' }, findings: [] },
    ],
  ];

  it.each(cases)('%s: the generated hook passes its generated tests', (name, cluster) => {
    const project = join(root, `proj-${name}`);
    mkdirSync(project, { recursive: true });
    const p = buildProposal({
      cluster,
      ruleId: 'R-0042',
      proposalId: 'P-0042',
      context: { defaultBranch: 'trunk', checks: [], instructionFile: 'CLAUDE.md' },
    });
    expect(p.rung).toBe(2);
    for (const c of renderAll(p.ops, project)) {
      mkdirSync(join(project, c.path, '..'), { recursive: true });
      writeFileSync(join(project, c.path), c.after);
    }
    const r = spawnSync(process.execPath, ['--test', '.claude/hooks/strop-R-0042.test.mjs'], {
      cwd: project,
      encoding: 'utf8',
    });
    expect(r.stdout).toMatch(/[#ℹ] fail 0/);
    expect(r.status).toBe(0);
  });
});

describe('a broken hook', () => {
  it('warns that it did not check the call when it crashes, without blocking it', () => {
    const project = join(root, 'proj-crash');
    mkdirSync(project, { recursive: true });
    const p = buildProposal({
      cluster: { detector: 'masked-failure', facts: {}, findings: [] },
      ruleId: 'R-0044',
      proposalId: 'P-0044',
      // A project check pattern that is not a valid regex makes decide() throw.
      context: {
        defaultBranch: 'main',
        checks: [{ kind: 'test', regex: '(' }],
        instructionFile: 'CLAUDE.md',
      },
    });
    for (const c of renderAll(p.ops, project)) {
      mkdirSync(join(project, c.path, '..'), { recursive: true });
      writeFileSync(join(project, c.path), c.after);
    }
    const r = spawnSync(process.execPath, [join(project, '.claude/hooks/strop-R-0044.mjs')], {
      input: JSON.stringify({ tool_name: 'Bash', tool_input: { command: 'pnpm test | tail' } }),
      encoding: 'utf8',
    });
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(
      /rule R-0044 did not check this call: it crashed \(Invalid regular expression/,
    );
  });
});
