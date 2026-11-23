/**
 * Linking sessions to commits, and whether those commits were merged (PLAN.md §2, Git).
 *
 * Links, strongest first: the session id in a commit message (trailer) or in a merged PR's body
 * (gh), a commit SHA the session's own tool output printed (`[branch abc1234] message`), and
 * commits on the session's branch during the session plus a grace period. Each link records its
 * method; findings based on a branch-window link are labeled weak.
 *
 * "Merged" means reachable from the default branch; squash and rebase merges are found by
 * patch-id (one commit, or a chain of commits squashed into one), and by merged-PR data when gh is
 * available.
 */
import type { Session } from '../adapters/types.js';
import type { GhClient } from './gh.js';
import type { CommitInfo, Repo } from './repo.js';

export type LinkMethod = 'trailer' | 'pr-body' | 'sha-in-output' | 'branch-window';

const STRENGTH: Record<LinkMethod, number> = {
  trailer: 0,
  'pr-body': 1,
  'sha-in-output': 2,
  'branch-window': 3,
};

export function isWeak(method: LinkMethod): boolean {
  return method === 'branch-window';
}

export interface MergeState {
  how: 'ancestor' | 'patch-id' | 'squash-patch-id' | 'pr';
  /** The commit on the default branch that carries the change. */
  sha: string;
  pr?: number | undefined;
}

export interface LinkedCommit {
  sha: string;
  subject: string;
  authorName: string;
  authorEmail: string;
  date: string;
  method: LinkMethod;
  merged: MergeState | null;
  files: string[];
}

export interface LinkOptions {
  repo: Repo;
  defaultBranch: string;
  /** Minutes after a session's last event that its branch window still covers. */
  graceMinutes: number;
  gh?: GhClient | undefined;
}

/** `[branch abc1234] subject` (and `[branch (root-commit) abc1234]`) from git commit's output. */
const COMMIT_OUTPUT = /\[[^\]\n]*?\b([0-9a-f]{7,40})\]/g;

function bareId(sessionId: string): string {
  return sessionId.slice(sessionId.indexOf(':') + 1);
}

export function shasInOutput(session: Session): string[] {
  const out: string[] = [];
  for (const e of session.events) {
    if (e.kind !== 'tool_result' || e.output === undefined) continue;
    for (const m of e.output.matchAll(COMMIT_OUTPUT)) {
      if (m[1] !== undefined) out.push(m[1]);
    }
  }
  return out;
}

export function linkSessions(
  sessions: readonly Session[],
  opts: LinkOptions,
): Map<string, LinkedCommit[]> {
  const { repo } = opts;
  const all = (() => {
    try {
      return repo.log(['--all']);
    } catch {
      return [] as CommitInfo[];
    }
  })();
  const prs = opts.gh?.mergedPullRequests() ?? [];
  const result = new Map<string, LinkedCommit[]>();

  for (const s of sessions) {
    const found = new Map<string, LinkMethod>();
    const add = (sha: string | undefined, method: LinkMethod) => {
      if (sha === undefined) return;
      const prev = found.get(sha);
      if (prev === undefined || STRENGTH[method] < STRENGTH[prev]) found.set(sha, method);
    };
    const id = bareId(s.id);

    for (const c of all) if (`${c.subject}\n${c.body}`.includes(id)) add(c.sha, 'trailer');
    for (const pr of prs) {
      if (pr.body.includes(id)) for (const sha of pr.commits) add(repo.resolve(sha), 'pr-body');
    }
    for (const short of shasInOutput(s)) add(repo.resolve(short), 'sha-in-output');
    if (s.start !== undefined && s.end !== undefined) {
      const until = new Date(Date.parse(s.end) + opts.graceMinutes * 60_000).toISOString();
      for (const b of s.branches) {
        // Local and remote: unpushed commits are the session's too.
        const refs = repo.branchRefs(b);
        if (refs.length === 0) continue;
        for (const c of repo.log([
          '--no-merges',
          `--since=${s.start}`,
          `--until=${until}`,
          ...refs,
        ])) {
          add(c.sha, 'branch-window');
        }
      }
    }

    const linked: LinkedCommit[] = [];
    for (const [sha, method] of found) {
      const info = repo.commit(sha);
      if (info === undefined) continue;
      linked.push({
        sha,
        subject: info.subject,
        authorName: info.authorName,
        authorEmail: info.authorEmail,
        date: info.date,
        method,
        merged: null,
        files: repo.diff(sha).map((f) => f.path),
      });
    }
    linked.sort((a, b) => a.date.localeCompare(b.date) || a.sha.localeCompare(b.sha));
    markMerged(linked, opts, prs);
    result.set(s.id, linked);
  }
  return result;
}

function markMerged(
  commits: LinkedCommit[],
  opts: LinkOptions,
  prs: ReturnType<GhClient['mergedPullRequests']>,
): void {
  if (commits.length === 0) return;
  const { repo } = opts;
  const defaultRef = repo.branchRef(opts.defaultBranch);
  if (defaultRef === undefined) return;

  for (const c of commits) {
    if (!repo.isAncestor(c.sha, defaultRef)) continue;
    // The merge commit on the default branch's first-parent line that brought it in, if any;
    // for a fast-forward or a direct commit, the commit itself.
    const merge = repo
      .git([
        'log',
        '--ancestry-path',
        '--first-parent',
        '--merges',
        '--reverse',
        '--format=%H',
        `${c.sha}..${defaultRef}`,
      ])
      .split('\n')
      .find((l) => l.trim() !== '');
    const onLine = repo.git(['rev-list', '--first-parent', defaultRef]).split('\n').includes(c.sha);
    c.merged = { how: 'ancestor', sha: !onLine && merge !== undefined ? merge.trim() : c.sha };
  }
  let open = commits.filter((c) => c.merged === null);
  if (open.length === 0) return;

  // Patch ids of the default branch's commits since a while before the oldest open commit.
  const oldest = open.reduce((a, c) => (c.date < a ? c.date : a), open[0]?.date ?? '');
  const since = new Date(Date.parse(oldest) - 30 * 86_400_000).toISOString();
  const onDefault = repo.patchIds([`--since=${since}`, defaultRef]);
  for (const c of open) {
    const pid = repo.patchId({ sha: c.sha });
    const sha = pid !== undefined ? onDefault.get(pid) : undefined;
    if (sha !== undefined) c.merged = { how: 'patch-id', sha };
  }

  // A chain of commits squashed into one: compare the chain's combined diff.
  open = commits.filter((c) => c.merged === null);
  if (open.length >= 2) {
    const set = new Set(open.map((c) => c.sha));
    const parent = (sha: string) => repo.commit(sha)?.parents[0];
    const firsts = open.filter((c) => !set.has(parent(c.sha) ?? ''));
    const lasts = open.filter((c) => !open.some((d) => parent(d.sha) === c.sha));
    const first = firsts[0];
    const last = lasts[0];
    const base = first !== undefined ? parent(first.sha) : undefined;
    if (firsts.length === 1 && lasts.length === 1 && last !== undefined && base !== undefined) {
      const diff = repo.git(['diff', '--no-color', '--no-ext-diff', base, last.sha]);
      const pid = repo.patchId({ diff });
      const sha = pid !== undefined ? onDefault.get(pid) : undefined;
      if (sha !== undefined) for (const c of open) c.merged = { how: 'squash-patch-id', sha };
    }
  }

  for (const c of commits.filter((x) => x.merged === null)) {
    const pr = prs.find(
      (p) =>
        p.mergeCommit !== undefined &&
        p.commits.some((s) => c.sha.startsWith(s) || s.startsWith(c.sha)),
    );
    if (pr?.mergeCommit !== undefined) c.merged = { how: 'pr', sha: pr.mergeCommit, pr: pr.number };
  }
}
