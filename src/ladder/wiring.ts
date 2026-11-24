/**
 * Whether a lint-rung rule is wired in (M4 review): its files can be in place while the project's
 * ESLint config never enables it. Before a lint rule counts as active, `strop apply` asks ESLint
 * itself, with `eslint --print-config` on a file the rule covers.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

export interface Wiring {
  wired: boolean;
  /** What was checked and what it showed, for the user. */
  detail: string;
}

/** The first tracked file the rule's exposure paths cover, outside Strop's own rule files. */
function sampleFile(project: string, paths: readonly RegExp[]): string | undefined {
  let files: string[];
  try {
    files = execFileSync('git', ['ls-files'], { cwd: project, encoding: 'utf8' })
      .split('\n')
      .filter((f) => f !== '');
  } catch {
    return undefined;
  }
  return files.find((f) => !f.startsWith('strop-rules/') && paths.some((p) => p.test(f)));
}

function enabled(setting: unknown): boolean {
  const level = Array.isArray(setting) ? (setting as unknown[])[0] : setting;
  return level === 1 || level === 2 || level === 'warn' || level === 'error';
}

/**
 * Asks the project's ESLint whether `eslintRule` is enabled for a file the rule covers. Anything
 * that keeps the question from being answered (no ESLint, no matching file, a config error) counts
 * as not wired, with the reason.
 */
export function lintWiring(project: string, eslintRule: string, paths: readonly RegExp[]): Wiring {
  const bin = join(project, 'node_modules', '.bin', 'eslint');
  if (!existsSync(bin))
    return { wired: false, detail: 'ESLint is not installed in the project (node_modules/.bin)' };
  const file = sampleFile(project, paths);
  if (file === undefined)
    return { wired: false, detail: 'no tracked file in the project matches the rule yet' };
  const r = spawnSync(bin, ['--print-config', file], { cwd: project, encoding: 'utf8' });
  if (r.status !== 0) {
    const why = (r.stderr || r.stdout).trim().split('\n')[0] ?? '';
    return { wired: false, detail: `\`eslint --print-config ${file}\` failed: ${why}` };
  }
  let config: { rules?: Record<string, unknown> } | undefined;
  try {
    config = JSON.parse(r.stdout) as { rules?: Record<string, unknown> } | undefined;
  } catch {
    return { wired: false, detail: `\`eslint --print-config ${file}\` did not print JSON` };
  }
  const setting = config?.rules?.[eslintRule];
  if (setting === undefined)
    return {
      wired: false,
      detail: `\`eslint --print-config ${file}\` has no ${eslintRule}: the config does not load it`,
    };
  if (!enabled(setting))
    return {
      wired: false,
      detail: `\`eslint --print-config ${file}\` shows ${eslintRule} turned off`,
    };
  return {
    wired: true,
    detail: `\`eslint --print-config ${file}\` shows ${eslintRule} at ${JSON.stringify(Array.isArray(setting) ? (setting as unknown[])[0] : setting)}`,
  };
}
