/** strop.config.yaml (PLAN.md §8.1). Every key is optional. */
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import { parse as parseYaml } from 'yaml';
import { z } from 'zod';
import { isDefaultPlanningDoc } from './detect/checklist.js';
import type { DetectConfig } from './detect/types.js';
import type { RedactPattern } from './redact/index.js';

export const CONFIG_FILE = 'strop.config.yaml';

const RedactPatternConfig = z.strictObject({
  name: z.string().min(1),
  regex: z.string().min(1),
  flags: z.string().optional(),
});

export const Config = z.strictObject({
  /**
   * Paths (globs, relative to the repo) the diff-based checks skip: strop check and the git side of
   * suppression-added and test-weakened. For fixtures that plant problems on purpose.
   */
  exclude: z.array(z.string().min(1)).default([]),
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
  /** Store a redacted excerpt with each evidence pointer, or the pointer and hash only. */
  evidence: z.enum(['excerpts', 'pointers-only']).default('excerpts'),
  git: z
    .strictObject({
      /** The default branch; detected from the repo when not set. */
      defaultBranch: z.string().min(1).optional(),
      /** Minutes after a session ends that its branch window still links commits. */
      graceMinutes: z.number().int().min(0).default(30),
      /** Commits after a session's commit within which a fix by someone else counts. */
      fixWindow: z.number().int().positive().default(5),
      /** Use gh for merged-PR data when it is installed and authenticated. */
      gh: z.enum(['auto', 'off']).default('auto'),
    })
    .prefault({}),
  detect: z
    .strictObject({
      toolError: z
        .strictObject({
          /** Error categories tried before the built-in ones, in order. */
          categories: z.array(RedactPatternConfig).default([]),
        })
        .prefault({}),
      missingTool: z.strictObject({ window: z.number().int().positive().default(10) }).prefault({}),
      repeatedCommand: z.strictObject({ min: z.number().int().min(2).default(3) }).prefault({}),
      /** Check commands (by kind) tried before the built-in ones. */
      checks: z
        .array(
          z.strictObject({
            kind: z.string().min(1),
            regex: z.string().min(1),
            flags: z.string().optional(),
          }),
        )
        .default([]),
      /** Planning-doc globs for checklist detectors (defaults to docs markdown and PLAN/TODO/SPEC files). */
      checklists: z.array(z.string().min(1)).default([]),
    })
    .prefault({}),
  /** Measuring rules (PLAN.md §2, Measurement): `strop baseline` and `strop report`. */
  measure: z
    .strictObject({
      /**
       * Files of hand-labeled findings ({ labels: [{ detector, event, verdict: tp | fp }] }),
       * relative to the project. Findings labeled fp are not counted as recurrences.
       */
      labels: z.array(z.string().min(1)).default([]),
      /** Days without exposure after which a rule is dormant. */
      dormantDays: z.number().int().positive().default(60),
      /** Caveats printed at the top of every `strop report` (how far its numbers can be trusted). */
      notes: z.array(z.string().min(1)).default([]),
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

function compile(p: { regex: string; flags?: string | undefined }): RegExp {
  const flags = (p.flags ?? '').replace('g', '');
  return new RegExp(p.regex, flags);
}

export function detectConfig(config: Config): DetectConfig {
  return {
    categories: config.detect.toolError.categories.map((c) => ({
      name: c.name,
      regex: compile(c),
    })),
    missingToolWindow: config.detect.missingTool.window,
    repeatedCommandMin: config.detect.repeatedCommand.min,
    defaultBranch: config.git.defaultBranch ?? 'main',
    checks: config.detect.checks.map((c) => ({ kind: c.kind, regex: compile(c) })),
    fixWindow: config.git.fixWindow,
    exclude: globMatcher(config.exclude),
    isPlanningDoc:
      config.detect.checklists.length > 0
        ? globMatcher(config.detect.checklists)
        : isDefaultPlanningDoc,
  };
}

/**
 * A matcher for repo-relative paths: `**` matches across directories, `*` and `?` within one,
 * and a pattern ending in `/` matches everything under that directory.
 */
export function globMatcher(globs: readonly string[]): (path: string) => boolean {
  const res = globs.map((g) => {
    const glob = g.endsWith('/') ? `${g}**` : g;
    let re = '';
    for (let i = 0; i < glob.length; i++) {
      const c = glob.charAt(i);
      if (c === '*' && glob.charAt(i + 1) === '*') {
        re += '.*';
        i += 1;
        if (glob.charAt(i + 1) === '/') i += 1;
      } else if (c === '*') re += '[^/]*';
      else if (c === '?') re += '[^/]';
      else re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
    }
    return new RegExp(`^${re}$`);
  });
  return (path) => res.some((r) => r.test(path.replace(/^\.\//, '')));
}

/** Resolves a user-given path: ~ expands to the home directory, relative paths to the project. */
export function resolveUserPath(p: string, project: string, home: string = homedir()): string {
  if (p === '~' || p.startsWith('~/')) return join(home, p.slice(1));
  return isAbsolute(p) ? p : resolve(project, p);
}
