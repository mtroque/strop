import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { claudeProjectDirs, projectDirName } from '../../src/adapters/claude-code/locate.js';
import { repo } from '../../fixtures/builders/git.js';

// realpath: git reports worktree paths resolved, and tmpdir() may be a symlink (macOS).
const root = realpathSync(mkdtempSync(join(tmpdir(), 'strop-locate-test-')));
afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

describe('locating Claude Code transcripts', () => {
  it('encodes a working directory the way Claude Code does', () => {
    expect(projectDirName('/home/alice/my.app')).toBe('-home-alice-my-app');
  });

  it('includes the directories of git worktrees, and nothing else', () => {
    const r = repo(join(root, 'app'));
    r.commit('chore: init', { files: { 'a.txt': 'a' } });
    r.git('worktree', 'add', '--quiet', join(root, 'app-wt'), '-b', 'wt');
    const dirs = claudeProjectDirs(join(root, 'app'), '/h');
    expect(dirs).toEqual([
      join('/h/.claude/projects', projectDirName(join(root, 'app'))),
      join('/h/.claude/projects', projectDirName(join(root, 'app-wt'))),
    ]);
  });

  it('falls back to the project itself outside a git repo', () => {
    expect(claudeProjectDirs('/nonexistent/x', '/h')).toEqual([
      '/h/.claude/projects/-nonexistent-x',
    ]);
  });
});
