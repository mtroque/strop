/** strop.config.yaml (PLAN.md §8.1). Every key is optional. */
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { z } from 'zod';
import type { RedactPattern } from './redact/index.js';

export const CONFIG_FILE = 'strop.config.yaml';

const RedactPatternConfig = z.strictObject({
  name: z.string().min(1),
  regex: z.string().min(1),
  flags: z.string().optional(),
});

export const Config = z.strictObject({
  sources: z
    .strictObject({
      claudeCode: z
        .strictObject({
          /** Extra transcript files or directories, relative to the project or starting with ~. */
          paths: z.array(z.string()).default([]),
        })
        .prefault({}),
    })
    .prefault({}),
  redact: z
    .strictObject({
      patterns: z.array(RedactPatternConfig).default([]),
      entropy: z.boolean().default(true),
    })
    .prefault({}),
});
export type Config = z.infer<typeof Config>;

export function loadConfig(project: string): Config {
  const file = join(project, CONFIG_FILE);
  if (!existsSync(file)) return Config.parse({});
  const raw: unknown = parseYaml(readFileSync(file, 'utf8')) ?? {};
  const result = Config.safeParse(raw);
  if (!result.success) {
    throw new Error(`${CONFIG_FILE}: ${z.prettifyError(result.error)}`);
  }
  return result.data;
}

export function redactPatterns(config: Config): RedactPattern[] {
  return config.redact.patterns.map((p) => {
    const flags = p.flags ?? '';
    return { name: p.name, regex: new RegExp(p.regex, flags.includes('g') ? flags : flags + 'g') };
  });
}

/** Resolves a user-given path: ~ expands to the home directory, relative paths to the project. */
export function resolveUserPath(p: string, project: string, home: string = homedir()): string {
  if (p === '~' || p.startsWith('~/')) return join(home, p.slice(1));
  return isAbsolute(p) ? p : resolve(project, p);
}
