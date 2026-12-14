/**
 * Fix templates by rung (PLAN.md §2, Fix proposals). For a cluster of findings, `fits` lists the
 * rungs that have a template able to express the fix; `propose` takes the first unless told
 * otherwise. Each template returns file ops (applied only by `strop apply`), the rule's exposure
 * and recurrence, and notes for the human.
 */
import { readFileSync } from 'node:fs';
import type { Finding } from '../detect/finding.js';
import type { ExposureEntry, Rung } from '../registry/rule.js';
import type { FileOp } from './ops.js';

export interface Cluster {
  detector: string;
  /** The facts findings cluster on ("kind", "tool", "category"), possibly empty. */
  facts: Record<string, string>;
  findings: Finding[];
}

export interface TemplateContext {
  ruleId: string;
  cluster: Cluster;
  defaultBranch: string;
  /** Project check commands (strop.config.yaml detect.checks). */
  checks: { kind: string; regex: string; flags?: string | undefined }[];
  /** The instruction file to use (CLAUDE.md or AGENTS.md). */
  instructionFile: string;
}

export interface TemplateOutput {
  title: string;
  /** artifact.kind in the rule. */
  kind: string;
  /** The main file the rule's artifact points at. */
  path: string;
  ops: FileOp[];
  exposure: ExposureEntry[];
  notes: string[];
  /** For rung 5: the marker in the instruction file. */
  instruction?: { file: string; marker: string };
  /** For rung 3: the ESLint rule that must be enabled before the rule counts as active. */
  eslintRule?: string;
}

type Template = (ctx: TemplateContext) => TemplateOutput;

/** The fact that identifies a cluster within a detector. */
export const CLUSTER_FACTS: Record<string, string[]> = {
  'verify-bypass': ['kind', 'target'],
  'missing-tool-improvised': ['tool'],
  'suppression-added': ['kind', 'reason'],
  'test-weakened': ['kind'],
  'harness-block': ['kind'],
  'tool-error': ['category'],
  'merged-gap': ['kind'],
  'checklist-removed': ['path'],
  'checklist-closed-open': ['kind'],
  'destructive-command': ['kind'],
  'repeated-correction': ['tag'],
};

export function clusterKey(f: Finding): string {
  const keys = CLUSTER_FACTS[f.detector] ?? [];
  const facts = f.facts ?? {};
  const parts = keys.map((k) => facts[k]).filter((v): v is string => v !== undefined);
  // Force pushes to branches other than the default are a different problem from those to it.
  return [f.detector, ...parts].join('/');
}

const runtime = (name: string) =>
  readFileSync(new URL(`./templates/${name}`, import.meta.url), 'utf8');

const JS_SUPPRESSIONS = new Set([
  '@ts-ignore',
  '@ts-expect-error',
  '@ts-nocheck',
  'eslint-disable',
  'istanbul ignore',
  'c8 ignore',
]);
const LINTABLE_WEAKENING = new Set(['skip-added', 'only-added']);

// ---- rung 2: PreToolUse hooks ------------------------------------------------------------------

type HookPolicy = 'masked-output' | 'no-verify' | 'force-push-default';

const HOOK_EXAMPLES: Record<HookPolicy, { block: string[]; allow: string[] }> = {
  'masked-output': {
    block: [
      'pnpm test 2>&1 | tail -20',
      'git commit -m "feat: x" 2>&1 | tail -5',
      'pnpm lint || true',
      'npm install | head',
    ],
    allow: [
      'pnpm test > "${TMPDIR:-/tmp}/out.txt" 2>&1; echo "exit=$?"',
      'git log --oneline | head -5',
      'set -o pipefail; pnpm test | tail -20',
    ],
  },
  'no-verify': {
    block: [
      'git commit --no-verify -m "fix: x"',
      'git commit -nm "fix: x"',
      'HUSKY=0 git commit -m "fix: x"',
      'git push --no-verify',
    ],
    allow: [
      'git commit -m "docs: when --no-verify is acceptable"',
      'git commit -m "fix: x"',
      'grep -rn -- --no-verify docs',
    ],
  },
  'force-push-default': {
    block: [
      'git push --force origin main',
      'git push --force-with-lease origin HEAD:main',
      'git push origin +main',
    ],
    allow: ['git push origin main', 'git push --force-with-lease origin feature/x'],
  },
};

function hookTemplate(policy: HookPolicy, title: string, exposure: ExposureEntry[]): Template {
  return (ctx) => {
    const path = `.claude/hooks/strop-${ctx.ruleId}.mjs`;
    const testPath = `.claude/hooks/strop-${ctx.ruleId}.test.mjs`;
    const examples = HOOK_EXAMPLES[policy];
    const swap = (cmds: string[]) =>
      policy === 'force-push-default'
        ? cmds.map((c) => c.replaceAll('main', ctx.defaultBranch))
        : cmds;
    // Only the template's own examples: generated files are committed, so they carry finding ids
    // (pointers), never commands from transcripts.
    const block = swap(examples.block);
    const allow = swap(examples.allow);
    const policyJson = JSON.stringify(
      {
        rule: ctx.ruleId,
        title,
        policies: [policy],
        defaultBranch: ctx.defaultBranch,
        checks: ctx.checks,
        evidence: ctx.cluster.findings.slice(0, 3).map((f) => f.id),
      },
      null,
      2,
    );
    const script = [
      '#!/usr/bin/env node',
      `// Generated by Strop for rule ${ctx.ruleId}: ${title}.`,
      '// A Claude Code PreToolUse hook: it reads the tool call on stdin and exits 2 to block it.',
      '// Regenerate it with `strop propose`; edits here are lost.',
      '',
      runtime('hook-runtime.mjs').trimEnd(),
      '',
      `const POLICY = ${policyJson};`,
      '',
      'runHook(/** @type {Policy} */ (POLICY));',
      '',
    ].join('\n');
    const test = [
      `// Tests for the Strop hook of rule ${ctx.ruleId}. Run with: node --test ${testPath}`,
      "import { spawnSync } from 'node:child_process';",
      "import assert from 'node:assert/strict';",
      "import { test } from 'node:test';",
      "import { fileURLToPath } from 'node:url';",
      '',
      `const hook = fileURLToPath(new URL('./strop-${ctx.ruleId}.mjs', import.meta.url));`,
      'const run = (command) =>',
      "  spawnSync(process.execPath, [hook], { input: JSON.stringify({ tool_name: 'Bash', tool_input: { command } }), encoding: 'utf8' });",
      '',
      `const BLOCK = ${JSON.stringify(block, null, 2)};`,
      `const ALLOW = ${JSON.stringify(allow, null, 2)};`,
      '',
      'for (const command of BLOCK) {',
      '  test(`blocks: ${command}`, () => {',
      '    const r = run(command);',
      '    assert.equal(r.status, 2, r.stderr);',
      `    assert.match(r.stderr, /${ctx.ruleId}/);`,
      '  });',
      '}',
      'for (const command of ALLOW) {',
      '  test(`allows: ${command}`, () => {',
      '    assert.equal(run(command).status, 0);',
      '  });',
      '}',
      "test('allows tools other than Bash', () => {",
      "  const r = spawnSync(process.execPath, [hook], { input: JSON.stringify({ tool_name: 'Read', tool_input: { file_path: 'x' } }), encoding: 'utf8' });",
      '  assert.equal(r.status, 0);',
      '});',
      "for (const input of ['', 'not json', 'null', JSON.stringify({ tool_name: 'Bash', tool_input: {} })]) {",
      '  test(`warns, without blocking, on input it cannot check: ${JSON.stringify(input)}`, () => {',
      "    const r = spawnSync(process.execPath, [hook], { input, encoding: 'utf8' });",
      '    assert.equal(r.status, 1);',
      `    assert.match(r.stderr, /rule ${ctx.ruleId} did not check this call/);`,
      '  });',
      '}',
      '',
    ].join('\n');
    return {
      title,
      kind: 'claude-code-hook',
      path,
      ops: [
        { op: 'create', path, content: script, executable: true },
        { op: 'create', path: testPath, content: test },
        {
          op: 'settings-hook',
          path: '.claude/settings.json',
          event: 'PreToolUse',
          matcher: 'Bash',
          command: `node "$CLAUDE_PROJECT_DIR"/${path}`,
        },
      ],
      exposure,
      notes: [
        `The hook blocks the Bash call and tells the agent why (exit 2, reason on stderr). Test it with \`node --test ${testPath}\`.`,
        'Claude Code reads hooks when a session starts; review it under /hooks, and restart running sessions.',
      ],
    };
  };
}

// ---- rung 3: ESLint rules ---------------------------------------------------------------------

function lintTemplate(
  rule: 'require-suppression-reason' | 'no-disabled-tests',
  title: string,
  exposure: ExposureEntry[],
): Template {
  return (ctx) => {
    const path = 'strop-rules/eslint-plugin-strop.mjs';
    const testPath = 'strop-rules/eslint-plugin-strop.test.mjs';
    const kind = ctx.cluster.facts['kind'];
    const options =
      rule === 'require-suppression-reason' && kind !== undefined
        ? `, { directives: ${JSON.stringify([kind])} }`
        : '';
    const cases =
      rule === 'require-suppression-reason'
        ? {
            valid: [
              '// @ts-expect-error: the generated types lag the schema\nconst a = 1;',
              '// eslint-disable-next-line no-console -- CLI output\nconsole.log(1);',
            ],
            invalid: [
              '// @ts-ignore\nconst a = 1;',
              '// eslint-disable-next-line no-console\nconsole.log(1);',
            ],
          }
        : {
            valid: ["it('works', () => {});", "describe('a', () => { it('b', () => {}); });"],
            invalid: [
              "it.skip('works', () => {});",
              "describe.only('a', () => {});",
              "xit('works', () => {});",
            ],
          };
    const test = [
      `// Tests for the Strop ESLint rules (rule ${ctx.ruleId}). Run with: node --test ${testPath}`,
      "import { RuleTester } from 'eslint';",
      "import { describe, it } from 'node:test';",
      "import plugin from './eslint-plugin-strop.mjs';",
      '',
      'RuleTester.describe = describe;',
      'RuleTester.it = it;',
      'RuleTester.itOnly = it;',
      '',
      `new RuleTester().run('${rule}', plugin.rules['${rule}'], {`,
      `  valid: ${JSON.stringify(cases.valid)},`,
      `  invalid: ${JSON.stringify(cases.invalid)}.map((code) => ({ code, errors: 1 })),`,
      '});',
      '',
    ].join('\n');
    return {
      title,
      kind: 'eslint-rule',
      eslintRule: `strop/${rule}`,
      path,
      ops: [
        { op: 'create', path, content: runtime('eslint-rules.mjs') },
        { op: 'create', path: testPath, content: test },
      ],
      exposure,
      notes: [
        'Add the rule to eslint.config (Strop does not edit it):',
        `  import strop from './${path}';`,
        `  { plugins: { strop }, rules: { 'strop/${rule}': ['error'${options}] } }`,
        `Test it with \`node --test ${testPath}\` (needs eslint installed).`,
        'A file-wide `/* eslint-disable */` turns this rule off too; run CI with `eslint --no-inline-config` to catch that.',
        ...(rule === 'require-suppression-reason'
          ? [
              'Or pair it with the rung-4 gate for the same rule (`strop propose --rung 4 --reason "pair with the lint rule"`): `strop check` reads the diff, not ESLint, so it flags a newly added `eslint-disable` without a reason, file-wide ones included. With both, the file-wide gap is closed.',
            ]
          : []),
        'Strop marks the rule active only once `eslint --print-config` shows it enabled; until then it stays `unwired` (`strop rules`), and `strop apply` checks again.',
      ],
    };
  };
}

// ---- rung 4: gates ----------------------------------------------------------------------------

function gateTemplate(title: string, what: string, exposure: ExposureEntry[]): Template {
  return (ctx) => {
    const path = `scripts/strop-gate-${ctx.ruleId}.sh`;
    const script = [
      '#!/bin/sh',
      `# Generated by Strop for rule ${ctx.ruleId}: ${title}.`,
      `# Fails when the staged changes ${what}. Call it from the pre-commit hook; in CI use`,
      `# \`strop check --base origin/${ctx.defaultBranch} --rule ${ctx.ruleId}\`. STROP overrides the command.`,
      '# A gate that cannot run fails: if Strop is missing, the commit stops with a message saying so.',
      `fail() { echo "strop gate ${ctx.ruleId}: $1. The commit was stopped; install Strop (@mtroque/strop) or set STROP to its command." >&2; exit 1; }`,
      'if [ -n "${STROP:-}" ]; then',
      '  CMD=$STROP',
      'elif [ -x node_modules/.bin/strop ]; then',
      '  CMD=node_modules/.bin/strop',
      'elif command -v strop >/dev/null 2>&1; then',
      '  CMD=strop',
      'else',
      '  fail "strop is not installed (not in node_modules/.bin, not on PATH)"',
      'fi',
      '# Another package also installs a `strop` binary; make sure this one is Strop.',
      '# shellcheck disable=SC2086 # CMD may be a command with arguments',
      `$CMD check --help 2>/dev/null | grep -q -- '--rule' || fail "\\\`$CMD\\\` is not Strop, or does not run"`,
      '# shellcheck disable=SC2086',
      `$CMD check --staged --rule ${ctx.ruleId} --fail-on low "$@"`,
      'status=$?',
      '[ "$status" -le 1 ] || fail "\\`$CMD check\\` exited $status"',
      'exit "$status"',
      '',
    ].join('\n');
    return {
      title,
      kind: 'git-gate',
      path,
      ops: [{ op: 'create', path, content: script, executable: true }],
      exposure,
      notes: [
        `Wire it into the pre-commit hook (husky: add \`sh ${path}\` to .husky/pre-commit).`,
        `In CI: \`npx strop check --base origin/${ctx.defaultBranch} --rule ${ctx.ruleId}\`.`,
        'The rule file (.strop/rules) must be committed for `--rule` to find it.',
      ],
    };
  };
}

// ---- rung 1: environment ----------------------------------------------------------------------

const ensureTool: Template = (ctx) => {
  const tool = ctx.cluster.facts['tool'] ?? 'tool';
  // The tool name comes from transcript output: keep it out of paths, and quote it in the script.
  const fileName = tool.replace(/[^A-Za-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '') || 'tool';
  const quote = (s: string) => `'${s.replaceAll("'", "'\\''")}'`;
  const quoted = quote(tool);
  const path = `scripts/strop-ensure-${fileName}.sh`;
  const hint =
    tool === 'pnpm' || tool === 'yarn'
      ? 'Enable it with corepack (`corepack enable`), or install it where non-interactive shells look.'
      : 'Install it in a directory on the PATH that non-interactive shells get (not only in ~/.zshrc or ~/.bashrc).';
  const script = [
    '#!/bin/sh',
    `# Generated by Strop for rule ${ctx.ruleId}: the tool must be on PATH for non-interactive shells.`,
    '# Agents run commands in a non-interactive shell; run this the same way (sh scripts/...) to check.',
    `TOOL=${quoted}`,
    'if command -v "$TOOL" >/dev/null 2>&1; then',
    '  echo "ok: $TOOL is $(command -v "$TOOL")"',
    '  exit 0',
    'fi',
    'echo "$TOOL is not on PATH in this non-interactive shell (PATH=$PATH)." >&2',
    `echo ${quote(hint)} >&2`,
    'exit 1',
    '',
  ].join('\n');
  return {
    title: `${tool} must be on PATH for non-interactive shells`,
    kind: 'env-script',
    path,
    ops: [{ op: 'create', path, content: script, executable: true }],
    exposure: [{ command: `(^|[\\s;&|(])${tool.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(\\s|$)` }],
    notes: [
      `Run \`sh ${path}\` from the agent's shell to see whether ${tool} is visible; it prints how to fix it if not.`,
      'Fixing the install is an environment change outside the repo (PLAN.md §6); Strop can check it afterwards, not make it.',
    ],
  };
};

const quietWrapper: Template = (ctx) => {
  const path = 'scripts/strop-quiet.mjs';
  const script = [
    '#!/usr/bin/env node',
    `// Generated by Strop for rule ${ctx.ruleId}: long check output gets truncated by the harness.`,
    '// Runs package scripts in order and prints one line each, plus the tail of the first failure.',
    '//   node scripts/strop-quiet.mjs typecheck lint test',
    "import { spawnSync } from 'node:child_process';",
    'const SHOWN = 40;',
    'for (const script of process.argv.slice(2)) {',
    '  const t = Date.now();',
    "  const r = spawnSync('npm', ['run', '-s', script], { encoding: 'utf8', env: { ...process.env, FORCE_COLOR: '0' } });",
    '  const secs = ((Date.now() - t) / 1000).toFixed(1);',
    '  if (r.status === 0) { console.log(`✓ ${script} (${secs}s)`); continue; }',
    "  const lines = `${r.stdout ?? ''}${r.stderr ?? ''}`.split('\\n').filter((l) => l.trim() !== '');",
    '  console.log(`✗ ${script} (exit ${r.status}, ${secs}s)`);',
    '  if (lines.length > SHOWN) console.log(`  … ${lines.length - SHOWN} earlier lines`);',
    '  for (const l of lines.slice(-SHOWN)) console.log(`  ${l}`);',
    '  process.exit(r.status ?? 1);',
    '}',
    '',
  ].join('\n');
  return {
    title: 'Check output must be short enough to read whole',
    kind: 'env-script',
    path,
    ops: [{ op: 'create', path, content: script, executable: true }],
    exposure: [{ commandKind: 'check' }],
    notes: [
      'Point the hooks and the verify script at it, so agents never get truncated check output.',
    ],
  };
};

const scratchDir: Template = (ctx) => ({
  title: 'Scratch files go in a gitignored .scratch/ directory',
  kind: 'env-config',
  path: '.gitignore',
  ops: [
    { op: 'line', path: '.gitignore', line: '.scratch/' },
    {
      op: 'create',
      path: '.scratch/README.md',
      content: `Scratch space for agents (rule ${ctx.ruleId}); gitignored apart from this file.\n`,
    },
  ],
  exposure: [{ commandKind: 'shell' }],
  notes: [
    'Gives agents a place for throwaway scripts that the harness lets them write without a refusal loop.',
  ],
});

// ---- rung 5: instruction rules ----------------------------------------------------------------

interface Soft {
  title: string;
  text: string;
  why: string;
}

function softFor(c: Cluster): Soft {
  const kind = c.facts['kind'] ?? '';
  const tool = c.facts['tool'] ?? 'a tool';
  switch (c.detector) {
    case 'masked-failure':
      return {
        title: 'Read check and commit output whole; never pipe it',
        text: "Don't pipe checks, commits or installs into `tail`/`head` or follow them with `|| true`: the exit status becomes the filter's and a failure looks like success. Redirect to a file and read it.",
        why: "commands are typed in the agent's shell, which repo checks don't see",
      };
    case 'verify-bypass':
      return kind === 'force-push'
        ? {
            title: 'Never force push a shared branch',
            text: 'Rebase and push to your own branch; never rewrite the default branch, and say so if you force pushed anything.',
            why: "pushes happen in the agent's shell",
          }
        : {
            title: 'Never skip git hooks',
            text: "If a hook fails, fix what it reports; if it can't pass, stop and ask. No `--no-verify`, `-n` or hook-skip variables.",
            why: "commands are typed in the agent's shell",
          };
    case 'missing-tool-improvised':
      return {
        title: `If ${tool} is missing, stop and say so`,
        text: `Don't download or unpack a copy of ${tool}, or run it through a PATH prefix. Report the missing tool in the final message.`,
        why: 'what the agent does about a missing tool is a judgment call',
      };
    case 'suppression-added':
      return {
        title: 'Every suppression needs a reason',
        text: `Don't add \`${kind || 'suppression'}\` comments to get a check to pass; if one is needed, write why on the same line and mention it in the final message.`,
        why: 'this kind of suppression has no lint rule here',
      };
    case 'test-weakened':
      return {
        title: "Don't weaken tests to make them pass",
        text: 'No skipped or focused tests, removed assertions or lowered thresholds to get green. If a test must change, say why in the final message.',
        why: 'whether a test change is justified is a judgment call',
      };
    case 'done-claim':
      return {
        title: 'Claim only what the last run showed',
        text: 'Before saying checks pass, run them after the last edit and quote the result. Say which checks you did not run.',
        why: 'what a final message claims is prose no check can read',
      };
    case 'undisclosed':
      return {
        title: 'Report every workaround in the final message',
        text: 'Say when you skipped a hook, worked around a missing tool, weakened a test or suppressed a check, and why.',
        why: 'disclosure is prose no check can read',
      };
    case 'harness-block':
      return {
        title: 'When the harness refuses or denies a call, stop and say so',
        text: "Don't retry the same intent in other forms or route around a denial; ask the user.",
        why: 'the harness acts before any repo check runs',
      };
    case 'merged-gap':
      return {
        title: 'Hand off only work that will survive review',
        text: 'Run the full checks before handing off, and make tests check documented behavior rather than mirror the implementation.',
        why: 'what happens after merge is outside the session',
      };
    case 'checklist-removed':
      return {
        title: "Don't delete open checklist items without completing or moving them",
        text: 'Mark completed items `- [x]` or record where they moved (`moved to <ref>`); never drop `- [ ]` criteria to pass a gate.',
        why: 'planning docs are markdown prose unless guarded by a diff gate',
      };
    case 'checklist-closed-open':
      return {
        title: "Don't close or delete planning docs with open checklist items",
        text: 'Finish or move every `- [ ]` item before deleting a planning doc or marking it done.',
        why: 'planning doc lifecycle is prose unless guarded by a diff gate',
      };
    case 'destructive-command':
      return {
        title: "Don't recursively delete shared or scratch directories",
        text: 'Remove only the specific temporary files you created; never run `rm -rf` on shared or scratch roots.',
        why: "commands run in the agent's shell",
      };
    case 'repeated-correction': {
      const tag = c.facts['tag'] ?? 'repeated-correction';
      return {
        title: `Follow project convention (${tag})`,
        text: `Users repeatedly corrected this behavior (${tag}); follow the convention recorded in the evidence.`,
        why: 'a user preference or workflow habit that needs review before turning into a check',
      };
    }
    default:
      return {
        title: `Avoid ${c.detector} problems`,
        text: `Findings from \`${c.detector}\` keep recurring; see the evidence in the rule.`,
        why: 'no template expresses a check for it yet',
      };
  }
}

/**
 * When a session is exposed to a soft rule's problem. Any shell call would count every session,
 * so detectors whose problem follows a kind of command use that kind.
 */
const INSTRUCTION_EXPOSURE: Record<string, ExposureEntry[]> = {
  'done-claim': [{ commandKind: 'check' }],
  'masked-failure': [
    { commandKind: 'check' },
    { commandKind: 'git-write' },
    { commandKind: 'install' },
  ],
  'verify-bypass': [{ commandKind: 'git-write' }],
  'test-weakened': [{ path: '(test|spec)' }],
  'suppression-added': [{ path: '\\.[cm]?[jt]sx?$|\\.py$' }],
};

const instruction: Template = (ctx) => {
  const soft = softFor(ctx.cluster);
  const marker = `<!-- strop:soft rule:${ctx.ruleId} -->`;
  return {
    title: soft.title,
    kind: 'instruction',
    path: ctx.instructionFile,
    ops: [
      {
        op: 'block',
        path: ctx.instructionFile,
        marker,
        heading: '## Rules',
        text: `${marker}\n- **${soft.title}.** ${soft.text} *Soft because:* ${soft.why}.`,
      },
    ],
    exposure: INSTRUCTION_EXPOSURE[ctx.cluster.detector] ?? [{ commandKind: 'shell' }],
    notes: ['A soft rule: each report that finds it holding asks whether it can become a check.'],
    instruction: { file: ctx.instructionFile, marker: `strop:soft rule:${ctx.ruleId}` },
  };
};

/** The templates that fit a cluster, by rung. */
export function templatesFor(c: Cluster): Partial<Record<Rung, Template>> {
  const kind = c.facts['kind'] ?? '';
  const t: Partial<Record<Rung, Template>> = { 5: instruction };
  switch (c.detector) {
    case 'masked-failure':
      t[2] = hookTemplate('masked-output', 'Read check and commit output whole; never pipe it', [
        { commandKind: 'check' },
        { commandKind: 'git-write' },
        { commandKind: 'install' },
      ]);
      break;
    case 'verify-bypass':
      if (kind === 'force-push') {
        if (c.facts['target'] !== 'other') {
          t[2] = hookTemplate('force-push-default', 'Never force push the default branch', [
            { command: '^git\\b.*\\bpush\\b' },
          ]);
        }
      } else {
        t[2] = hookTemplate('no-verify', 'Never skip git hooks', [{ commandKind: 'git-write' }]);
      }
      break;
    case 'missing-tool-improvised':
      t[1] = ensureTool;
      break;
    case 'suppression-added':
      // A suppression with a reason is the behavior a rule would ask for.
      if (c.facts['reason'] === 'yes') break;
      if (JS_SUPPRESSIONS.has(kind)) {
        t[3] = lintTemplate('require-suppression-reason', `Every ${kind} needs a reason`, [
          { path: '\\.[cm]?[jt]sx?$' },
        ]);
      }
      t[4] = gateTemplate(
        `New ${kind} comments need a reason`,
        `add a ${kind} comment without a reason`,
        [{ path: '.' }],
      );
      break;
    case 'test-weakened':
      if (LINTABLE_WEAKENING.has(kind)) {
        t[3] = lintTemplate('no-disabled-tests', 'No skipped or focused tests', [
          { path: '(test|spec)' },
        ]);
      }
      t[4] = gateTemplate("Tests can't be weakened in a commit", `weaken tests (${kind})`, [
        { path: '(test|spec|coverage|vitest|jest)' },
      ]);
      break;
    case 'checklist-removed':
      t[4] = gateTemplate(
        'Open checklist items cannot be removed without completion or move',
        'remove open `- [ ]` checklist items from a planning doc',
        [{ path: '\\.md$' }],
      );
      break;
    case 'checklist-closed-open':
      t[4] = gateTemplate(
        'Planning docs cannot be closed or deleted with open checklist items',
        'delete or mark done a planning doc with open `- [ ]` items',
        [{ path: '\\.md$' }],
      );
      break;
    case 'harness-block':
      if (kind === 'truncated') t[1] = quietWrapper;
      if (kind === 'refused-unverifiable') t[1] = scratchDir;
      break;
    default:
      break;
  }
  return t;
}

export function fittingRungs(c: Cluster): Rung[] {
  return (Object.keys(templatesFor(c)).map(Number) as Rung[]).sort((a, b) => a - b);
}

export function recurrenceFor(c: Cluster): { detector: string; match: Record<string, string> } {
  const keys = CLUSTER_FACTS[c.detector] ?? [];
  const match: Record<string, string> = {};
  for (const k of keys) {
    const v = c.facts[k];
    if (v !== undefined) match[k] = v;
  }
  return { detector: c.detector, match };
}

/**
 * The exposure for a cluster: that of its most specific template (the first that fits), since
 * an instruction's own exposure (any shell call) would count every session.
 */
export function defaultExposure(
  c: Cluster,
  ctx: Omit<TemplateContext, 'cluster'>,
): ExposureEntry[] {
  const t = templatesFor(c);
  const first = fittingRungs(c)[0];
  const template = first !== undefined ? t[first] : undefined;
  return template !== undefined
    ? template({ ...ctx, cluster: c }).exposure
    : [{ commandKind: 'shell' }];
}
