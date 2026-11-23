/**
 * Reading a repository with the git CLI (PLAN.md §2: "The repo is read with git, no libgit2").
 * Read-only: nothing here writes to the repo.
 */
import { execFileSync } from 'node:child_process';
import { parseDiff, type FileDiff } from './diff.js';

export interface CommitInfo {
  sha: string;
  parents: string[];
  authorName: string;
  authorEmail: string;
  /** Committer date, ISO 8601. */
  date: string;
  subject: string;
  body: string;
}

const SEP = '\x1f';
const END = '\x1e';
const FORMAT = ['%H', '%P', '%an', '%ae', '%cI', '%s', '%b'].join('%x1f') + '%x1e';

function parseLog(out: string): CommitInfo[] {
  return out
    .split(END)
    .map((r) => r.replace(/^\n/, ''))
    .filter((r) => r.trim() !== '')
    .map((r) => {
      const [
        sha = '',
        parents = '',
        authorName = '',
        authorEmail = '',
        date = '',
        subject = '',
        body = '',
      ] = r.split(SEP);
      return {
        sha,
        parents: parents.split(' ').filter((p) => p !== ''),
        authorName,
        authorEmail,
        date,
        subject,
        body: body.trim(),
      };
    });
}

export class Repo {
  readonly dir: string;
  private readonly diffs = new Map<string, FileDiff[]>();
  private readonly commits = new Map<string, CommitInfo>();

  constructor(dir: string) {
    this.dir = dir;
  }

  /** The repository root containing `dir`, or undefined when it isn't in a git work tree. */
  static find(dir: string): Repo | undefined {
    try {
      const top = execFileSync('git', ['rev-parse', '--show-toplevel'], {
        cwd: dir,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      }).trim();
      return top === '' ? undefined : new Repo(top);
    } catch {
      return undefined;
    }
  }

  git(args: string[], input?: string): string {
    return execFileSync('git', args, {
      cwd: this.dir,
      encoding: 'utf8',
      maxBuffer: 256 * 1024 * 1024,
      stdio: ['pipe', 'pipe', 'pipe'],
      ...(input !== undefined ? { input } : {}),
    });
  }

  /** Runs git and reports success instead of throwing (for checks like --is-ancestor). */
  ok(args: string[]): boolean {
    try {
      this.git(args);
      return true;
    } catch {
      return false;
    }
  }

  /** The full SHA of a commit-ish, or undefined if it doesn't name a commit here. */
  resolve(rev: string): string | undefined {
    try {
      return this.git(['rev-parse', '--verify', '--quiet', `${rev}^{commit}`]).trim() || undefined;
    } catch {
      return undefined;
    }
  }

  hasRef(ref: string): boolean {
    return this.ok(['show-ref', '--verify', '--quiet', ref]);
  }

  /** The default branch: origin's HEAD, else main, else master, else the current branch. */
  defaultBranch(): string {
    try {
      const head = this.git([
        'symbolic-ref',
        '--quiet',
        '--short',
        'refs/remotes/origin/HEAD',
      ]).trim();
      if (head.startsWith('origin/')) return head.slice('origin/'.length);
    } catch {
      // No origin/HEAD; fall through.
    }
    if (this.hasRef('refs/heads/main') || this.hasRef('refs/remotes/origin/main')) return 'main';
    if (this.hasRef('refs/heads/master') || this.hasRef('refs/remotes/origin/master'))
      return 'master';
    try {
      return this.git(['symbolic-ref', '--quiet', '--short', 'HEAD']).trim() || 'main';
    } catch {
      return 'main';
    }
  }

  /** Every ref of a branch that exists: the local branch and its remote-tracking branch. */
  branchRefs(branch: string): string[] {
    return [`refs/heads/${branch}`, `refs/remotes/origin/${branch}`].filter((r) => this.hasRef(r));
  }

  /**
   * The ref that says what is merged: the remote-tracking branch if it exists (a commit is merged
   * once it is on the remote's branch), else the local one.
   */
  branchRef(branch: string): string | undefined {
    if (this.hasRef(`refs/remotes/origin/${branch}`)) return `refs/remotes/origin/${branch}`;
    if (this.hasRef(`refs/heads/${branch}`)) return `refs/heads/${branch}`;
    return undefined;
  }

  log(args: string[]): CommitInfo[] {
    const list = parseLog(this.git(['log', `--format=${FORMAT}`, ...args]));
    for (const c of list) this.commits.set(c.sha, c);
    return list;
  }

  commit(sha: string): CommitInfo | undefined {
    const cached = this.commits.get(sha);
    if (cached !== undefined) return cached;
    try {
      return this.log(['-1', sha])[0];
    } catch {
      return undefined;
    }
  }

  /** A file's contents at a revision (`<rev>:<path>`, or `:<path>` for the index), if it exists. */
  show(spec: string): string | undefined {
    try {
      return this.git(['show', spec]);
    } catch {
      return undefined;
    }
  }

  isAncestor(sha: string, of: string): boolean {
    return this.ok(['merge-base', '--is-ancestor', sha, of]);
  }

  /** The files a commit changed, with added and removed lines (against its first parent). */
  diff(sha: string): FileDiff[] {
    const cached = this.diffs.get(sha);
    if (cached !== undefined) return cached;
    const out = this.git([
      'show',
      '--format=',
      '--no-color',
      '--no-ext-diff',
      '-U0',
      '-M',
      '--diff-merges=first-parent',
      sha,
    ]);
    const files = parseDiff(out);
    this.diffs.set(sha, files);
    return files;
  }

  /** A diff between two trees, or of the index/working tree (args as for `git diff`). */
  diffOf(args: string[]): FileDiff[] {
    return parseDiff(this.git(['diff', '--no-color', '--no-ext-diff', '-U0', '-M', ...args]));
  }

  /** `git patch-id --stable` of a commit (or of a diff text), undefined for an empty diff. */
  patchId(shaOrDiff: { sha: string } | { diff: string }): string | undefined {
    const text =
      'sha' in shaOrDiff
        ? this.git(['show', '--format=', '--no-color', '--no-ext-diff', shaOrDiff.sha])
        : shaOrDiff.diff;
    if (text.trim() === '') return undefined;
    const out = this.git(['patch-id', '--stable'], text).trim();
    const id = out.split(/\s+/)[0];
    return id === undefined || id === '' ? undefined : id;
  }

  /** Patch ids of the non-merge commits in a range, keyed by patch id. */
  patchIds(rangeArgs: string[]): Map<string, string> {
    const text = this.git([
      'log',
      '--no-merges',
      '--format=commit %H',
      '-p',
      '--no-color',
      '--no-ext-diff',
      ...rangeArgs,
    ]);
    const ids = new Map<string, string>();
    if (text.trim() === '') return ids;
    for (const line of this.git(['patch-id', '--stable'], text).split('\n')) {
      const [pid, sha] = line.trim().split(/\s+/);
      if (pid !== undefined && sha !== undefined && !ids.has(pid)) ids.set(pid, sha);
    }
    return ids;
  }
}
