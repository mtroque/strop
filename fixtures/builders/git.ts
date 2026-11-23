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
  author?: { name: string; email: string };
  /** Overrides the scripted commit date. */
  date?: string;
}

const DEFAULT_AUTHOR = { name: 'Fixture Author', email: 'author@example.invalid' };

export class RepoBuilder {
  readonly dir: string;
  private readonly start: number;
  private readonly stepMs: number;
  private commits = 0;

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
    const date = opts.date ?? new Date(this.start + this.commits * this.stepMs).toISOString();
    const author = opts.author ?? DEFAULT_AUTHOR;
    this.git(
      '-c',
      `user.name=${author.name}`,
      '-c',
      `user.email=${author.email}`,
      'commit',
      '--quiet',
      '--allow-empty',
      '-m',
      message,
      { GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date },
    );
    this.commits += 1;
    return this.head();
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
