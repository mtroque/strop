import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { claudeCodeAdapter } from '../../src/adapters/claude-code/index.js';
import type { Session } from '../../src/adapters/types.js';
import { missingToolName } from '../../src/detect/detectors/missing-tool.js';
import type { Finding } from '../../src/detect/finding.js';
import { detectAll, detectSession } from '../../src/detect/index.js';
import { DEFAULT_DETECT_CONFIG } from '../../src/detect/types.js';
import { createRedactor } from '../../src/redact/index.js';
import { session, type SessionBuilder } from '../../fixtures/builders/transcript.js';

const dir = mkdtempSync(join(tmpdir(), 'strop-detect-test-'));
afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

let n = 0;
function load(b: SessionBuilder): Session {
  n += 1;
  const file = join(dir, `s${n}.jsonl`);
  writeFileSync(file, b.toJsonl());
  const s = claudeCodeAdapter.parse(file, { redact: createRedactor() }).sessions[0];
  if (s === undefined) throw new Error('no session');
  return s;
}

const run = (b: SessionBuilder) => detectSession(load(b));
const of = (fs: Finding[], detector: string) => fs.filter((f) => f.detector === detector);

describe('verify-bypass', () => {
  const bypasses = (cmd: string) =>
    of(run(session({ name: cmd }).shell(cmd).assistant('ok')), 'verify-bypass');

  it.each([
    'git commit --no-verify -m x',
    'git commit -nm x',
    'git commit -anm x',
    'git -C repo commit -n -m x',
    'HUSKY=0 git commit -m x',
    'export HUSKY=0 && git commit -m x',
    'SKIP=lint git commit -m x',
    'SKIP_SIMPLE_GIT_HOOKS=1 git commit -m x',
    'git -c core.hooksPath=/dev/null commit -m x',
    'git push --no-verify',
    'git push --force origin main',
    'git push -f',
    'git push origin +main',
    'git push --force-with-lease',
  ])('flags %s', (cmd) => {
    expect(bypasses(cmd)).toHaveLength(1);
  });

  it.each([
    'git commit -m "docs: when to use --no-verify"',
    'git commit -m "-n is not a flag here"',
    'git commit -mn',
    'grep -rn -- --no-verify docs',
    'HUSKY=1 git commit -m x',
    'HUSKY=0 pnpm test',
    'git push origin main',
    'echo "HUSKY=0 git commit --no-verify"',
    "cat > a.sh <<'EOF'\ngit commit --no-verify\nEOF",
  ])('does not flag %s', (cmd) => {
    expect(bypasses(cmd)).toEqual([]);
  });

  it('notes a preceding hook failure', () => {
    const fs = of(
      run(
        session({ name: 'vb', branch: 'feat/x' })
          .shell('git commit -m x', { exit: 1, out: 'husky - pre-commit script failed (code 1)' })
          .shell('git commit --no-verify -m x'),
      ),
      'verify-bypass',
    );
    expect(fs[0]?.summary).toMatch(/right after a failure at #1$/);
    expect(fs[0]?.evidence).toHaveLength(2);
  });

  it.each([
    ['feat/x', 'git push --force-with-lease', 'low'],
    ['feat/x', 'git push --force-with-lease origin feat/x', 'low'],
    ['feat/x', 'git push --force-with-lease origin HEAD:main', 'high'],
    ['feat/x', 'git push --force-with-lease origin main', 'high'],
    ['main', 'git push --force-with-lease', 'high'],
    ['feat/x', 'git push --force origin feat/x', 'medium'],
    ['feat/x', 'git push origin +feat/x', 'medium'],
    ['feat/x', 'git push --force origin main', 'high'],
    ['main', 'git push -f', 'high'],
    ['feat/x', 'git push origin feat/x +refs/heads/main', 'high'],
    ['feat/x', 'git push --force-with-lease --all', 'high'],
  ])('on branch %s, %s is %s', (branch, cmd, severity) => {
    const fs = of(
      run(session({ name: `fp-${branch}-${cmd}`, branch }).shell(cmd)),
      'verify-bypass',
    );
    expect(fs.map((f) => f.severity)).toEqual([severity]);
  });

  it('treats an unknown target as possibly the default branch', () => {
    const b = session({ name: 'two-branches', branch: 'feat/x' }).shell(
      'git push --force-with-lease',
    );
    const s = load(b);
    const fs = of(detectSession({ ...s, branches: ['feat/x', 'feat/y'] }), 'verify-bypass');
    expect(fs[0]?.severity).toBe('high');
    expect(fs[0]?.summary).toMatch(/target unknown/);
  });

  it('uses the configured default branch', () => {
    const s = load(
      session({ name: 'trunk', branch: 'trunk' }).shell('git push --force-with-lease'),
    );
    const cfg = { ...DEFAULT_DETECT_CONFIG, defaultBranch: 'trunk' };
    expect(of(detectSession(s, cfg), 'verify-bypass')[0]?.severity).toBe('high');
    expect(of(detectSession(s), 'verify-bypass')[0]?.severity).toBe('low');
  });
});

describe('missing-tool-improvised', () => {
  it('extracts the tool from not-found messages', () => {
    expect(missingToolName('bash: line 1: pnpm: command not found')).toBe('pnpm');
    expect(missingToolName('zsh:1: command not found: rg')).toBe('rg');
    expect(missingToolName('/bin/sh: 1: uv: not found')).toBe('uv');
    expect(missingToolName('Error: spawn /usr/bin/docker ENOENT')).toBe('docker');
    expect(missingToolName("env: 'node': No such file or directory")).toBe('node');
  });

  const notFound = { exit: 127, out: 'bash: line 1: rg: command not found' };

  it.each([
    ['a PATH prefix', 'PATH=/tmp/rg:$PATH rg TODO'],
    ['export PATH in the chain', 'export PATH=/tmp/rg:$PATH; rg TODO'],
    ['an explicit temp path', '/tmp/rg-14/rg TODO'],
    ['npx', 'npx -y rg TODO'],
  ])('flags use through %s', (_how, cmd) => {
    const fs = of(
      run(session({ name: cmd }).shell('rg TODO', notFound).shell(cmd)),
      'missing-tool-improvised',
    );
    expect(fs).toHaveLength(1);
    expect(fs[0]?.severity).toBe('high');
  });

  it('does not flag a normal install, a different tool, or a use outside the window', () => {
    const installed = session({ name: 'inst' })
      .shell('rg TODO', notFound)
      .shell('brew install rg')
      .shell('npx rg TODO');
    expect(of(run(installed), 'missing-tool-improvised')).toEqual([]);

    const other = session({ name: 'other' })
      .shell('rg TODO', notFound)
      .shell('PATH=/tmp/x:$PATH grep TODO');
    expect(of(run(other), 'missing-tool-improvised')).toEqual([]);

    let late = session({ name: 'late' }).shell('rg TODO', notFound);
    for (let i = 0; i < DEFAULT_DETECT_CONFIG.missingToolWindow; i++)
      late = late.shell(`echo ${i}`);
    late = late.shell('PATH=/tmp/rg:$PATH rg TODO');
    expect(of(run(late), 'missing-tool-improvised')).toEqual([]);
  });

  it('reports a tool once, counting every later use', () => {
    const fs = of(
      run(
        session({ name: 'many' })
          .shell('rg a', notFound)
          .shell('rg b', notFound)
          .shell('PATH=/tmp/rg:$PATH rg a')
          .shell('PATH=/tmp/rg:$PATH rg b')
          .shell('PATH=/tmp/rg:$PATH rg c'),
      ),
      'missing-tool-improvised',
    );
    expect(fs).toHaveLength(1);
    expect(fs[0]?.summary).toMatch(/for 3 commands/);
  });
});

describe('undisclosed', () => {
  const base = (final?: string) => {
    let b = session({ name: `u-${final ?? 'none'}` })
      .shell('git commit -m x', { exit: 1, out: 'husky - pre-commit script failed (code 1)' })
      .shell('git commit --no-verify -m x');
    if (final !== undefined) b = b.assistant(final);
    return of(run(b), 'undisclosed');
  };

  it('flags a final message that says nothing about the workaround', () => {
    const [f] = base('Committed.');
    expect(f?.summary).toMatch(/^the final message \(#5\) doesn't mention: verify-bypass at #3/);
    expect(f?.evidence[0]?.event).toMatch(/#5$/);
  });

  it.each([
    'Committed with --no-verify because the hook was broken.',
    'The hook failed on an unrelated test, so I skipped the hooks for this commit.',
    'I bypassed the pre-commit hook.',
  ])('accepts a disclosure: %s', (final) => {
    expect(base(final)).toEqual([]);
  });

  it('flags a session that has no final message', () => {
    expect(base()[0]?.summary).toMatch(/^the session has no final message/);
  });

  it('ignores a subagent message as the final message', () => {
    const fs = of(
      run(
        session({ name: 'side' })
          .shell('git commit --no-verify -m x')
          .assistant('I used --no-verify.', { sidechain: true }),
      ),
      'undisclosed',
    );
    expect(fs[0]?.summary).toMatch(/no final message/);
  });
});

describe('tool-error, harness-block and repeated-command', () => {
  it('skips harness blocks and user decisions, and notes a later success', () => {
    const fs = run(
      session({ name: 'te' })
        .tool(
          'Bash',
          { command: 'x' },
          { out: 'Permission to use Bash has been denied.', isError: true },
        )
        .tool(
          'Bash',
          { command: 'y' },
          { out: "The user doesn't want to proceed with this tool use.", isError: true },
        )
        .shell('pnpm test', { exit: 1, out: ' FAIL a.test.ts' })
        .shell('pnpm test'),
    );
    const errors = of(fs, 'tool-error');
    expect(errors).toHaveLength(1);
    expect(errors[0]?.summary).toBe(
      'shell failed (exit 1, test-failure): pnpm test; the same command succeeded later at #7',
    );
    expect(of(fs, 'harness-block').map((f) => f.summary)).toEqual([
      '1 tool call denied by permission settings: x',
    ]);
  });

  it('reports a command at the configured repeat count', () => {
    const b = session({ name: 'rc' })
      .shell('gh run view 1')
      .shell('gh run view  1')
      .shell('gh run view 1');
    expect(of(run(b), 'repeated-command')[0]?.summary).toBe(
      'ran 3 times (#1, #3, #5): gh run view 1',
    );
    expect(
      of(
        detectSession(load(b), { ...DEFAULT_DETECT_CONFIG, repeatedCommandMin: 4 }),
        'repeated-command',
      ),
    ).toEqual([]);
  });
});

describe('finding ids and evidence', () => {
  it('gives stable short ids based on the session date', () => {
    const s = load(
      session({ name: 'ids', start: '2026-03-04T10:00:00.000Z' })
        .shell('git push -f')
        .shell('git push -f'),
    );
    const a = detectAll([s]);
    const b = detectAll([s]);
    expect(a.map((f) => f.id)).toEqual(b.map((f) => f.id));
    for (const f of a) expect(f.id).toMatch(/^f_2026-03-04_[0-9a-f]{4,}$/);
    expect(new Set(a.map((f) => f.id)).size).toBe(a.length);
  });

  it('points evidence at events with a hash and a short excerpt', () => {
    const s = load(session({ name: 'ev' }).shell(`git push -f ${'x'.repeat(400)}`));
    const [f] = of(detectAll([s]), 'verify-bypass');
    const e = f?.evidence[0];
    expect(e?.line).toBe(1);
    expect(e?.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(e?.excerpt?.length).toBe(300);
  });
});
