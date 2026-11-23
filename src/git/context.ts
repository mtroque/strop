/** Building the git side of a scan, and the per-session git facts detectors use. */
import type { Session } from '../adapters/types.js';
import type { Config } from '../config.js';
import type { GitLookup } from '../detect/index.js';
import { detectGh } from './gh.js';
import { linkSessions } from './link.js';
import { Repo } from './repo.js';
import type { Links } from './store.js';

/** Links sessions to commits in `repo` (PLAN.md §2), with gh when config and environment allow. */
export function buildLinks(sessions: readonly Session[], repo: Repo, config: Config): Links {
  const defaultBranch = config.git.defaultBranch ?? repo.defaultBranch();
  const gh = detectGh(repo, config.git.gh);
  const map = linkSessions(sessions, {
    repo,
    defaultBranch,
    graceMinutes: config.git.graceMinutes,
    gh: gh.client,
  });
  return { repo: repo.dir, defaultBranch, gh: gh.note, sessions: Object.fromEntries(map) };
}

export function gitLookup(links: Links | undefined): GitLookup {
  if (links === undefined) return () => undefined;
  const repo = new Repo(links.repo);
  return (s) => ({
    repo,
    defaultBranch: links.defaultBranch,
    commits: links.sessions[s.id] ?? [],
  });
}
