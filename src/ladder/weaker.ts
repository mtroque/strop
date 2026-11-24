/**
 * Whether a regenerated or replacement hook blocks less than the one installed (M5 review): run
 * both over the commands the installed hook was tested to block, and over those the new one is.
 * A command the old hook blocks and the new one lets through makes the change a weakening, which
 * needs a human approval.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** The BLOCK list of a generated hook test (`const BLOCK = [...]`). */
export function blockExamples(testSource: string | undefined): string[] {
  const m = testSource === undefined ? null : /const BLOCK = (\[[\s\S]*?\]);/.exec(testSource);
  if (m?.[1] === undefined) return [];
  try {
    const list = JSON.parse(m[1]) as unknown;
    return Array.isArray(list) ? list.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

function blocks(hookFile: string, command: string, cwd: string): boolean {
  const r = spawnSync(process.execPath, [hookFile], {
    input: JSON.stringify({ tool_name: 'Bash', tool_input: { command }, cwd }),
    encoding: 'utf8',
  });
  return r.status === 2;
}

/**
 * The first command the installed hook blocks and `next` would allow, or undefined. `corpus`
 * adds commands to try beyond the installed hook's own BLOCK examples.
 */
export function weakerHook(
  project: string,
  hookPath: string,
  next: string,
  corpus: readonly string[] = [],
): string | undefined {
  const current = join(project, hookPath);
  if (!existsSync(current)) return undefined;
  const testPath = current.replace(/\.mjs$/, '.test.mjs');
  const commands = [
    ...new Set([
      ...blockExamples(existsSync(testPath) ? readFileSync(testPath, 'utf8') : undefined),
      ...corpus,
    ]),
  ];
  const dir = mkdtempSync(join(tmpdir(), 'strop-weaker-'));
  try {
    const candidate = join(dir, 'next.mjs');
    writeFileSync(candidate, next);
    return commands.find((c) => blocks(current, c, project) && !blocks(candidate, c, project));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
