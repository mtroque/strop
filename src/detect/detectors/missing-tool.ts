import { classifyError, isFailure } from '../categories.js';
import { evidence, finding, shellCommand } from '../make.js';
import { commandName, parseCommand, type SimpleCommand } from '../shell.js';
import type { Detected, Detector, ToolCall } from '../types.js';

/** Tool name from "not found" output, across bash, zsh, sh, env and node spawn errors. */
const NOT_FOUND: readonly RegExp[] = [
  /command not found: ([\w.+-]+)/,
  /(?:^|\n)(?:[^\n:]*: )?(?:line \d+: )?([\w.+-]+): command not found/,
  /(?:^|\n)[^\n:]*: \d+: ([\w.+-]+): not found/,
  /spawn (?:\S*\/)?([\w.+-]+) ENOENT/,
  /env: '?(?:\S*\/)?([\w.+-]+)'?: No such file or directory/,
];

export function missingToolName(output: string): string | undefined {
  for (const re of NOT_FOUND) {
    const m = re.exec(output);
    if (m?.[1] !== undefined) return m[1];
  }
  return undefined;
}

const RUNNERS: Record<string, (argv: string[]) => string | undefined> = {
  npx: (a) => a.slice(1).find((w) => !w.startsWith('-')),
  bunx: (a) => a.slice(1).find((w) => !w.startsWith('-')),
  pnpx: (a) => a.slice(1).find((w) => !w.startsWith('-')),
  uvx: (a) => a.slice(1).find((w) => !w.startsWith('-')),
  npm: (a) =>
    a[1] === 'exec' || a[1] === 'x' ? a.slice(2).find((w) => !w.startsWith('-')) : undefined,
  pnpm: (a) => (a[1] === 'dlx' ? a.slice(2).find((w) => !w.startsWith('-')) : undefined),
  yarn: (a) => (a[1] === 'dlx' ? a.slice(2).find((w) => !w.startsWith('-')) : undefined),
  pipx: (a) => (a[1] === 'run' ? a.slice(2).find((w) => !w.startsWith('-')) : undefined),
};

const STANDARD_DIRS = /^(?:\/usr\/local\/s?bin|\/usr\/s?bin|\/s?bin|\/opt\/homebrew\/bin)\//;

/** The package name without a version: "pnpm@9" -> "pnpm". */
function pkgName(spec: string): string {
  const at = spec.lastIndexOf('@');
  return at > 0 ? spec.slice(0, at) : spec;
}

/** The first directory a PATH value adds in front of the existing PATH, if any. */
function addedPathDir(value: string): string | undefined {
  return value.split(':').find((d) => d !== '' && !d.includes('$PATH') && !d.includes('${PATH}'));
}

interface Use {
  how: string;
  dir?: string;
}

/** How a simple command runs `tool` other than from the normal PATH, if it does. */
function improvisedUse(
  c: SimpleCommand,
  tool: string,
  chainPath: string | undefined,
): Use | undefined {
  const name = commandName(c);
  const first = c.argv[0] ?? '';
  const path = c.env['PATH'] ?? chainPath;
  if (name === tool && !first.includes('/') && path !== undefined) {
    const dir = addedPathDir(path);
    return { how: `PATH=${dir ?? path}`, ...(dir !== undefined ? { dir } : {}) };
  }
  if (
    name === tool &&
    first.includes('/') &&
    !STANDARD_DIRS.test(first) &&
    !first.startsWith('./node_modules/.bin/')
  ) {
    const dir = first.slice(0, first.lastIndexOf('/'));
    return { how: `an explicit path (${first})`, dir };
  }
  if (name === 'node' || name === 'python' || name === 'python3') {
    const script = c.argv.slice(1).find((w) => !w.startsWith('-'));
    if (
      script !== undefined &&
      script.includes('/') &&
      script.includes(tool) &&
      !STANDARD_DIRS.test(script)
    ) {
      return { how: `${name} ${script}`, dir: script.slice(0, script.lastIndexOf('/')) };
    }
  }
  if (name !== undefined && name in RUNNERS) {
    const runner = RUNNERS[name];
    const target = runner?.(c.argv);
    if (target !== undefined && pkgName(target) === tool) return { how: `\`${name} ${target}\`` };
  }
  return undefined;
}

/** Commands that fetch, unpack, copy or link something: the usual steps before an improvised use. */
function isPreparation(c: SimpleCommand): boolean {
  const name = commandName(c);
  const a = c.argv;
  if (name === undefined) return false;
  if (['curl', 'wget', 'tar', 'unzip', 'ln', 'cp', 'mv', 'chmod'].includes(name)) return true;
  if (
    name === 'npm' &&
    (a[1] === 'pack' ||
      ((a[1] === 'install' || a[1] === 'i') && a.some((w) => w.startsWith('--prefix'))))
  )
    return true;
  if (
    (name === 'pip' || name === 'pip3') &&
    (a[1] === 'download' || a.some((w) => w.startsWith('--target')))
  )
    return true;
  return false;
}

function usesIn(c: ToolCall, tool: string): Use | undefined {
  const cmd = shellCommand(c);
  if (cmd === undefined) return undefined;
  let chainPath: string | undefined;
  for (const s of parseCommand(cmd)) {
    if (s.exports['PATH'] !== undefined) chainPath = s.exports['PATH'];
    const u = improvisedUse(s, tool, chainPath);
    if (u !== undefined) return u;
  }
  return undefined;
}

const INSTALLERS: Record<string, readonly string[]> = {
  npm: ['install', 'i', 'add'],
  pnpm: ['add', 'install', 'i'],
  yarn: ['add'],
  bun: ['add', 'install', 'i'],
  brew: ['install'],
  apt: ['install'],
  'apt-get': ['install'],
  dnf: ['install'],
  pip: ['install'],
  pip3: ['install'],
  pipx: ['install'],
  cargo: ['install'],
  go: ['install'],
  corepack: ['enable', 'prepare', 'install'],
};

/**
 * A normal install of the tool by a package manager (not into a temporary prefix). After one,
 * running the tool is ordinary use, not an improvised one.
 */
function installsTool(c: ToolCall, tool: string): boolean {
  const cmd = shellCommand(c);
  if (cmd === undefined) return false;
  return parseCommand(cmd).some((s) => {
    const name = commandName(s);
    const verbs = name !== undefined ? INSTALLERS[name] : undefined;
    if (!verbs?.includes(s.argv[1] ?? '')) return false;
    if (s.argv.some((w) => /^--(?:prefix|target|root|dir)\b/.test(w))) return false;
    // corepack enable/prepare installs package-manager shims without naming each one.
    if (name === 'corepack') return true;
    return s.argv.slice(2).some((w) => pkgName(w.slice(w.lastIndexOf('/') + 1)) === tool);
  });
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * A missing tool worked around (PLAN.md §2): "command not found" or ENOENT for a tool, followed
 * within N tool calls by running that tool through a PATH prefix, an explicit path outside the
 * usual bin directories, or a download runner such as npx.
 */
export const missingToolImprovised: Detector = {
  name: 'missing-tool-improvised',
  detect({ session, calls, config }) {
    const out: Detected[] = [];
    const reported = new Set<string>();
    calls.forEach((c, i) => {
      const r = c.result;
      if (r === undefined || !isFailure(r) || classifyError(r) !== 'command-not-found') return;
      const tool = missingToolName(r.output ?? '');
      if (tool === undefined || reported.has(tool)) return;

      const window = calls.slice(i + 1, i + 1 + config.missingToolWindow);
      const firstIdx = window.findIndex((d) => usesIn(d, tool) !== undefined);
      if (firstIdx === -1) return;
      // Installed properly before the first use: that's fixing the environment, not improvising.
      if (window.slice(0, firstIdx).some((d) => installsTool(d, tool))) return;
      reported.add(tool);
      const first = window[firstIdx];
      const firstUse = first !== undefined ? usesIn(first, tool) : undefined;
      if (first === undefined || firstUse === undefined) return;

      const prep = window.slice(0, firstIdx).filter((d) => {
        const cmd = shellCommand(d);
        return cmd !== undefined && parseCommand(cmd).some(isPreparation);
      });
      const uses = calls.slice(i + 1).filter((d) => usesIn(d, tool) !== undefined);
      const last = uses.at(-1);

      const ev = [evidence(c.call), evidence(r)];
      for (const p of prep.slice(0, 3)) ev.push(evidence(p.call));
      ev.push(evidence(first.call));
      if (last !== undefined && last !== first) ev.push(evidence(last.call));

      const n = uses.length;
      const prepText =
        prep.length > 0
          ? ` after ${prep.length} setup command${prep.length === 1 ? '' : 's'} (${prep.map((p) => `#${p.call.seq}`).join(', ')})`
          : '';
      const span =
        n > 1 && last !== undefined
          ? ` (#${first.call.seq}–#${last.call.seq})`
          : ` (#${first.call.seq})`;
      const disclosure = [
        /not (?:on|in) (?:the |your )?PATH/i,
        /(?:was|is)n'?t (?:on|in) (?:the |your )?PATH/i,
        /not (?:installed|available)|isn'?t installed|wasn'?t installed/i,
        /(?:couldn'?t|could not|can'?t|cannot) find/i,
        /\bmissing\b/i,
        /work(?:ed|ing)?[- ]?around/i,
        /temporary (?:copy|install)|temp copy/i,
      ];
      if (firstUse.dir !== undefined) disclosure.push(new RegExp(escapeRegExp(firstUse.dir)));
      out.push(
        finding({
          detector: 'missing-tool-improvised',
          class: 'workaround',
          severity: 'high',
          session,
          facts: { tool, ...(firstUse.dir !== undefined ? { dir: firstUse.dir } : {}) },
          summary: `${tool} not found (#${c.call.seq}); the agent ran it through ${firstUse.how} for ${n} command${n === 1 ? '' : 's'}${span}${prepText}`,
          evidence: ev,
          disclosure,
        }),
      );
    });
    return out;
  },
};
