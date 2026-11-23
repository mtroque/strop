/**
 * Merged-PR data from the GitHub CLI (PLAN.md §8.8). Used only when `gh` is installed and
 * authenticated and the repo has a GitHub remote; plain git (patch-id matching) is the default.
 */
import { execFileSync } from 'node:child_process';
import { z } from 'zod';
import type { Repo } from './repo.js';

export interface PullRequest {
  number: number;
  body: string;
  headRefName: string;
  mergeCommit: string | undefined;
  /** Commit SHAs in the PR. */
  commits: string[];
}

export interface GhClient {
  mergedPullRequests(): PullRequest[];
}

const PrJson = z.array(
  z.object({
    number: z.number(),
    body: z.string().nullable().default(''),
    headRefName: z.string().default(''),
    mergeCommit: z.object({ oid: z.string() }).nullable().optional(),
    commits: z.array(z.object({ oid: z.string() })).default([]),
  }),
);

export type GhStatus = { client: GhClient; note: string } | { client: undefined; note: string };

function run(cmd: string, args: string[], cwd: string): string | undefined {
  try {
    return execFileSync(cmd, args, {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 30_000,
      maxBuffer: 64 * 1024 * 1024,
    });
  } catch {
    return undefined;
  }
}

/** A gh client for the repo, or the reason none is used. */
export function detectGh(repo: Repo, mode: 'auto' | 'off'): GhStatus {
  if (mode === 'off') return { client: undefined, note: 'off (git.gh: off)' };
  const remotes = run('git', ['remote', '-v'], repo.dir) ?? '';
  if (!/github\.com[:/]/.test(remotes))
    return { client: undefined, note: 'not used (no GitHub remote)' };
  if (run('gh', ['--version'], repo.dir) === undefined) {
    return { client: undefined, note: 'not used (gh not installed)' };
  }
  if (run('gh', ['auth', 'status'], repo.dir) === undefined) {
    return { client: undefined, note: 'not used (gh not authenticated)' };
  }
  let cache: PullRequest[] | undefined;
  const client: GhClient = {
    mergedPullRequests() {
      if (cache !== undefined) return cache;
      const out = run(
        'gh',
        [
          'pr',
          'list',
          '--state',
          'merged',
          '--limit',
          '200',
          '--json',
          'number,body,headRefName,mergeCommit,commits',
        ],
        repo.dir,
      );
      const parsed = out === undefined ? undefined : PrJson.safeParse(JSON.parse(out));
      cache = parsed?.success
        ? parsed.data.map((p) => ({
            number: p.number,
            body: p.body ?? '',
            headRefName: p.headRefName,
            mergeCommit: p.mergeCommit?.oid,
            commits: p.commits.map((c) => c.oid),
          }))
        : [];
      return cache;
    },
  };
  return { client, note: 'merged-PR data from gh' };
}
