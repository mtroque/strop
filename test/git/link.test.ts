import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import type { Session } from '../../src/adapters/types.js';
import type { GhClient } from '../../src/git/gh.js';
import { linkSessions, shasInOutput } from '../../src/git/link.js';
import { Repo } from '../../src/git/repo.js';
import { OTHER_AUTHOR, repo } from '../../fixtures/builders/git.js';

const root = mkdtempSync(join(tmpdir(), 'strop-link-test-'));
afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

const ID = '3b1f6c2e-8d4a-4f1b-9c3e-2a7d5e6f8b90';

function session(extra: Partial<Session> = {}, outputs: string[] = []): Session {
  return {
    id: `claude-code:${ID}`,
    adapter: 'claude-code',
    file: 'x.jsonl',
    branches: [],
    versions: [],
    start: '2026-01-05T10:00:00.000Z',
    end: '2026-01-05T10:10:00.000Z',
    events: outputs.map((output, i) => ({
      session: `claude-code:${ID}`,
      seq: i + 1,
      source: { file: 'x.jsonl', line: i + 1 },
      actor: 'tool' as const,
      kind: 'tool_result' as const,
      output,
    })),
    ...extra,
  };
}

const opts = (dir: string, gh?: GhClient) => ({
  repo: new Repo(dir),
  defaultBranch: 'main',
  graceMinutes: 30,
  gh,
});

describe('linking sessions to commits', () => {
  it('finds commit SHAs in git commit output', () => {
    expect(
      shasInOutput(
        session({}, [
          '[feat/x 1a2b3c4] add x\n 1 file changed',
          '[main (root-commit) 9f8e7d6] init',
          'see [1/3] done',
        ]),
      ),
    ).toEqual(['1a2b3c4', '9f8e7d6']);
  });

  it('links by trailer, by output and by branch window, strongest method first', () => {
    const r = repo(join(root, 'methods'));
    r.commit('chore: init', { files: { 'a.txt': 'a' }, date: '2026-01-04T00:00:00Z' });
    r.branch('feat/x');
    const trailer = r.commit(`feat: a\n\nSession-Id: ${ID}`, {
      files: { 'b.txt': 'b' },
      date: '2026-01-05T10:01:00Z',
    });
    const printed = r.commit('feat: b', { files: { 'c.txt': 'c' }, date: '2026-01-05T10:02:00Z' });
    const window = r.commit('feat: c', { files: { 'd.txt': 'd' }, date: '2026-01-05T10:30:00Z' });
    r.commit('feat: too late', { files: { 'e.txt': 'e' }, date: '2026-01-05T11:30:00Z' });

    const s = session({ branches: ['feat/x'] }, [
      `[feat/x ${printed.slice(0, 7)}] feat: b`,
      `[feat/x ${trailer.slice(0, 7)}] feat: a`,
    ]);
    const links = linkSessions([s], opts(r.dir)).get(s.id) ?? [];
    expect(links.map((l) => [l.sha, l.method])).toEqual([
      [trailer, 'trailer'],
      [printed, 'sha-in-output'],
      [window, 'branch-window'],
    ]);
    expect(links[0]?.files).toEqual(['b.txt']);
    expect(links.every((l) => l.merged === null)).toBe(true);
  });

  it('ignores SHAs that are not commits in the repo', () => {
    const r = repo(join(root, 'unknown'));
    r.commit('chore: init', { files: { 'a.txt': 'a' } });
    const s = session({}, ['[main deadbee] not here']);
    expect(linkSessions([s], opts(r.dir)).get(s.id)).toEqual([]);
  });

  it('marks commits merged by ancestry, by merge commit and by patch id', () => {
    const r = repo(join(root, 'merged'));
    r.commit('chore: init', { files: { 'a.txt': 'a' } });
    r.branch('feat/m');
    const viaMerge = r.commit('feat: merged', { files: { 'm.txt': 'm' } });
    r.checkout('main');
    const mergeSha = r.merge('feat/m');
    r.branch('feat/p');
    const picked = r.commit('feat: picked', { files: { 'p.txt': 'p' } });
    r.checkout('main');
    r.commit('chore: unrelated', { files: { 'u.txt': 'u' } });
    r.git('cherry-pick', picked, { GIT_COMMITTER_DATE: '2026-01-06T00:00:00Z' });
    const pickedOnMain = r.head();

    const s = session({}, [
      `[feat/m ${viaMerge.slice(0, 7)}] x`,
      `[feat/p ${picked.slice(0, 7)}] y`,
    ]);
    const links = linkSessions([s], opts(r.dir)).get(s.id) ?? [];
    const by = Object.fromEntries(links.map((l) => [l.sha, l.merged]));
    expect(by[viaMerge]).toEqual({ how: 'ancestor', sha: mergeSha });
    expect(by[picked]).toEqual({ how: 'patch-id', sha: pickedOnMain });
  });

  it('uses merged-PR data from gh for links and merges', () => {
    const r = repo(join(root, 'gh'));
    r.commit('chore: init', { files: { 'a.txt': 'a' } });
    r.branch('feat/pr');
    const sha = r.commit('feat: in a PR', {
      files: { 'q.txt': 'q' },
      date: '2026-01-01T00:00:00Z',
    });
    r.checkout('main');
    r.commit('feat: squashed and edited (#7)', { files: { 'q.txt': 'q2' }, author: OTHER_AUTHOR });
    const mergeCommit = r.head();
    const gh: GhClient = {
      mergedPullRequests: () => [
        {
          number: 7,
          body: `Session: claude-code:${ID}`,
          headRefName: 'feat/pr',
          mergeCommit,
          commits: [sha],
        },
      ],
    };
    const s = session();
    const links = linkSessions([s], opts(r.dir, gh)).get(s.id) ?? [];
    expect(links.map((l) => [l.sha, l.method, l.merged])).toEqual([
      [sha, 'pr-body', { how: 'pr', sha: mergeCommit, pr: 7 }],
    ]);
  });
});

describe('repo', () => {
  it('detects the default branch', () => {
    const main = repo(join(root, 'def-main'));
    main.commit('chore: init', { files: { 'a.txt': 'a' } });
    expect(new Repo(main.dir).defaultBranch()).toBe('main');
    const trunk = repo(join(root, 'def-trunk'), { branch: 'trunk' });
    trunk.commit('chore: init', { files: { 'a.txt': 'a' } });
    expect(new Repo(trunk.dir).defaultBranch()).toBe('trunk');
  });

  it('finds the repo root, or nothing outside a repo', () => {
    const r = repo(join(root, 'find'));
    r.commit('chore: init', { files: { 'sub/a.txt': 'a' } });
    expect(Repo.find(join(r.dir, 'sub'))?.dir).toBe(r.dir);
    expect(Repo.find(root)).toBeUndefined();
  });
});
