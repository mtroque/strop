/**
 * Where Claude Code keeps transcripts: ~/.claude/projects/<cwd with non-alphanumerics replaced
 * by ->/*.jsonl. A project's sessions also live under the directories of its git worktrees.
 */
import { execFileSync } from 'node:child_process';
import { join, resolve } from 'node:path';

/** Claude Code's directory name for a working directory. */
export function projectDirName(cwd: string): string {
  return cwd.replace(/[^a-zA-Z0-9]/g, '-');
}

/** Paths of the repo's worktrees (including the main one), or just the project if not a repo. */
export function worktreePaths(project: string): string[] {
  try {
    const out = execFileSync('git', ['worktree', 'list', '--porcelain'], {
      cwd: project,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    const paths = out
      .split('\n')
      .filter((l) => l.startsWith('worktree '))
      .map((l) => l.slice('worktree '.length));
    return paths.length > 0 ? paths : [resolve(project)];
  } catch {
    return [resolve(project)];
  }
}

/** The transcript directories for a project: one per worktree, in order, without duplicates. */
export function claudeProjectDirs(project: string, home: string): string[] {
  const root = join(home, '.claude', 'projects');
  const dirs = [resolve(project), ...worktreePaths(project)].map((p) =>
    join(root, projectDirName(p)),
  );
  return [...new Set(dirs)];
}
