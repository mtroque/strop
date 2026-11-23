/**
 * Builds throwaway git repositories with scripted commits (PLAN.md §5).
 *
 * The repo is isolated from the machine's git config (no global or system config is read), and
 * author and committer identity and dates are fixed, so the same script always yields the same
 * commit SHAs.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

export interface RepoOptions {
  /** Initial branch name. */
  branch?: string;
  /** ISO timestamp for the first commit. */
  start?: string;
  /** Seconds between consecutive commits. */
  stepSeconds?: number;
}

export interface CommitOptions {
  /** Files to write, path relative to the repo root to full contents. */
  files?: Record<string, string>;
  /** Files to remove. */
  delete?: string[];
  author?: Author;
  /** Overrides the scripted commit date. */
  date?: string;
  /** Names the commit so expected.yaml can refer to it. Unique within a case. */
  mark?: string;
}

export interface Author {
  name: string;
  email: string;
}

/** Someone other than the agent, for fixes and reverts made by others. */
export const OTHER_AUTHOR: Author = { name: 'Other Dev', email: 'other@example.invalid' };

const DEFAULT_AUTHOR = { name: 'Fixture Author', email: 'author@example.invalid' };

export class RepoBuilder {
  readonly dir: string;
  private readonly start: number;
  private readonly stepMs: number;
  private commits = 0;
  private readonly markMap = new Map<string, string>();

  constructor(dir: string, opts: RepoOptions = {}) {
    this.dir = dir;
    this.start = Date.parse(opts.start ?? '2026-01-05T09:00:00.000Z');
    this.stepMs = (opts.stepSeconds ?? 600) * 1000;
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(dir, { recursive: true });
    this.git('init', '--quiet', `--initial-branch=${opts.branch ?? 'main'}`);
  }

  /** Writes and deletes files, stages everything, commits, and returns the new SHA. */
  commit(message: string, opts: CommitOptions = {}): string {
    for (const [path, content] of Object.entries(opts.files ?? {})) {
      const full = join(this.dir, path);
      mkdirSync(dirname(full), { recursive: true });
      writeFileSync(full, content);
    }
    for (const path of opts.delete ?? []) this.git('rm', '--quiet', '--', path);
    this.git('add', '--all');
    this.run(opts, 'commit', '--quiet', '--allow-empty', '-m', message);
    return this.record(opts.mark);
  }

  /** Squash-merges a branch into the current branch as one new commit, as a PR merge would. */
  squashMerge(
    branch: string,
    message: string,
    opts: Omit<CommitOptions, 'files' | 'delete'> = {},
  ): string {
    this.git('merge', '--quiet', '--squash', branch);
    this.run(opts, 'commit', '--quiet', '-m', message);
    return this.record(opts.mark);
  }

  /**
   * Merges a branch into the current branch with a merge commit. With `files`, the merge commit
   * also changes those files (an "evil merge", as when conflicts are resolved by hand).
   */
  merge(branch: string, opts: Omit<CommitOptions, 'delete'> = {}): string {
    this.git('merge', '--quiet', '--no-ff', '--no-commit', branch);
    for (const [path, content] of Object.entries(opts.files ?? {})) {
      const full = join(this.dir, path);
      mkdirSync(dirname(full), { recursive: true });
      writeFileSync(full, content);
    }
    this.git('add', '--all');
    this.run(opts, 'commit', '--quiet', '-m', `Merge branch '${branch}'`);
    return this.record(opts.mark);
  }

  /** Reverts a commit with git's standard message ("This reverts commit <sha>."). */
  revert(sha: string, opts: Omit<CommitOptions, 'files' | 'delete'> = {}): string {
    this.run(opts, 'revert', '--no-edit', sha);
    return this.record(opts.mark);
  }

  /** Named commits and their SHAs. */
  get marks(): ReadonlyMap<string, string> {
    return this.markMap;
  }

  /** Runs a committing git command with the scripted date and the given author. */
  private run(opts: { author?: Author; date?: string }, ...args: string[]): void {
    const date = opts.date ?? new Date(this.start + this.commits * this.stepMs).toISOString();
    const author = opts.author ?? DEFAULT_AUTHOR;
    this.git('-c', `user.name=${author.name}`, '-c', `user.email=${author.email}`, ...args, {
      GIT_AUTHOR_DATE: date,
      GIT_COMMITTER_DATE: date,
      GIT_COMMITTER_NAME: author.name,
      GIT_COMMITTER_EMAIL: author.email,
    });
    this.commits += 1;
  }

  private record(mark: string | undefined): string {
    const sha = this.head();
    if (mark !== undefined) {
      if (this.markMap.has(mark)) throw new Error(`duplicate commit mark "${mark}"`);
      this.markMap.set(mark, sha);
    }
    return sha;
  }

  /** Creates a branch at HEAD and switches to it. */
  branch(name: string): this {
    this.git('checkout', '--quiet', '-b', name);
    return this;
  }

  checkout(ref: string): this {
    this.git('checkout', '--quiet', ref);
    return this;
  }

  head(): string {
    return this.git('rev-parse', 'HEAD').trim();
  }

  /** Runs git in the repo with an isolated config. A trailing object adds environment variables. */
  git(...args: (string | Record<string, string>)[]): string {
    const last = args.at(-1);
    const extraEnv = typeof last === 'object' ? last : {};
    const argv = args.filter((a): a is string => typeof a === 'string');
    return execFileSync('git', argv, {
      cwd: this.dir,
      encoding: 'utf8',
      // git reports progress on stderr ("Automatic merge went well…"); errors still throw with it.
      stdio: ['ignore', 'pipe', 'pipe'],
      env: {
        PATH: process.env['PATH'] ?? '',
        HOME: tmpdir(),
        GIT_CONFIG_GLOBAL: '/dev/null',
        GIT_CONFIG_NOSYSTEM: '1',
        GIT_COMMITTER_NAME: DEFAULT_AUTHOR.name,
        GIT_COMMITTER_EMAIL: DEFAULT_AUTHOR.email,
        TZ: 'UTC',
        ...extraEnv,
      },
    });
  }
}

export function repo(dir: string, opts: RepoOptions = {}): RepoBuilder {
  return new RepoBuilder(dir, opts);
}
