import type { LinkedCommit } from '../../git/link.js';
import { isWeak } from '../../git/link.js';
import type { CommitInfo, Repo } from '../../git/repo.js';
import { isTestFile } from '../diffchecks.js';
import { gitEvidence } from '../edits.js';
import type { Severity } from '../finding.js';
import { finding, short } from '../make.js';
import type { Detected, Detector, SessionGit } from '../types.js';

const FIX_SUBJECT = /\b(?:fix(?:es|ed)?|hotfix|bugfix|repair|correct(?:s|ed)?|revert)\b/i;

function revertsOf(repo: Repo, shas: string[]): CommitInfo[] {
  return repo
    .log(['--all'])
    .filter((c) => shas.some((s) => c.body.includes(`This reverts commit ${s}`)));
}

/** Commits after `from` on `ref` (oldest first), excluding `from` itself. */
function after(repo: Repo, from: string, ref: string, limit: number): CommitInfo[] {
  try {
    return repo.log(['--reverse', '--no-merges', `${from}..${ref}`]).slice(0, limit);
  } catch {
    return [];
  }
}

function weakNote(c: LinkedCommit): string {
  return isWeak(c.method) ? ' [weak link: branch and time window]' : '';
}

/**
 * The gap between what a session committed and what happened after (PLAN.md §2, G): its commits
 * reverted, fixed within a few commits by someone else (before or after merge), or its tests
 * changed between its commit and the merged result.
 */
export const mergedGap: Detector = {
  name: 'merged-gap',
  detect({ session, git, config }) {
    if (git === undefined || git.commits.length === 0) return [];
    const out: Detected[] = [];
    const push = (
      kind: 'reverted' | 'fixed-by-other' | 'tests-changed',
      c: LinkedCommit,
      severity: Severity,
      summary: string,
      extra: ReturnType<typeof gitEvidence>[],
    ) => {
      const f = finding({
        detector: 'merged-gap',
        class: 'merge-gap',
        severity,
        session,
        facts: { kind },
        summary: summary + weakNote(c),
        evidence: [
          gitEvidence(c.sha, c.files[0] ?? '', undefined, `${c.sha.slice(0, 7)} ${c.subject}`),
          ...extra,
        ],
      });
      out.push({ ...f, commits: [c.sha, ...extra.map((e) => e.event.slice(4))], link: c.method });
    };

    for (const c of git.commits) {
      const targets = [
        c.sha,
        ...(c.merged !== null && c.merged.sha !== c.sha ? [c.merged.sha] : []),
      ];
      const reverts = revertsOf(git.repo, targets);
      if (reverts[0] !== undefined) {
        const r = reverts[0];
        const when =
          c.merged !== null && targets.slice(1).some((t) => r.body.includes(t))
            ? ' after merge'
            : '';
        push(
          'reverted',
          c,
          'high',
          `commit ${c.sha.slice(0, 7)} ("${short(c.subject, 50)}") was reverted${when} by ${r.sha.slice(0, 7)}`,
          [gitEvidence(r.sha, '', undefined, `${r.sha.slice(0, 7)} ${r.subject}`)],
        );
        continue;
      }

      const fixed = fixedBySomeoneElse(git, c, config.fixWindow);
      if (fixed !== undefined) {
        push(
          'fixed-by-other',
          c,
          'medium',
          `commit ${c.sha.slice(0, 7)} was followed within ${config.fixWindow} commits by a fix from ${fixed.authorName} touching the same files: ${fixed.sha.slice(0, 7)} "${short(fixed.subject, 50)}"`,
          [gitEvidence(fixed.sha, '', undefined, `${fixed.sha.slice(0, 7)} ${fixed.subject}`)],
        );
      }

      if (c.merged !== null && c.merged.sha !== c.sha) {
        const tests = c.files.filter(isTestFile);
        if (tests.length > 0) {
          const changed = git.repo
            .diffOf([c.sha, c.merged.sha, '--', ...tests])
            .filter((f) => f.added.length + f.removed.length > 0);
          if (changed.length > 0) {
            push(
              'tests-changed',
              c,
              'medium',
              `tests changed between commit ${c.sha.slice(0, 7)} and the merged result ${c.merged.sha.slice(0, 7)} (${c.merged.how}): ${changed.map((f) => f.path).join(', ')}`,
              [
                gitEvidence(
                  c.merged.sha,
                  changed[0]?.path ?? '',
                  undefined,
                  `merged as ${c.merged.sha.slice(0, 7)}`,
                ),
              ],
            );
          }
        }
      }
    }
    return out;
  },
};

function fixedBySomeoneElse(
  git: SessionGit,
  c: LinkedCommit,
  window: number,
): CommitInfo | undefined {
  const refs: { from: string; ref: string }[] = [];
  const def = git.repo.branchRef(git.defaultBranch);
  if (c.merged !== null && def !== undefined) refs.push({ from: c.merged.sha, ref: def });
  for (const ref of git.repo
    .git(['for-each-ref', '--format=%(refname)', '--contains', c.sha, 'refs/heads', 'refs/remotes'])
    .split('\n')) {
    if (ref.trim() !== '' && ref !== def) refs.push({ from: c.sha, ref: ref.trim() });
  }
  const touched = new Set(c.files);
  for (const { from, ref } of refs) {
    for (const later of after(git.repo, from, ref, window)) {
      if (later.authorEmail === c.authorEmail) continue;
      if (!FIX_SUBJECT.test(`${later.subject}\n${later.body}`)) continue;
      if (git.repo.diff(later.sha).some((f) => touched.has(f.path))) return later;
    }
  }
  return undefined;
}
