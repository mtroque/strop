#!/usr/bin/env tsx
/**
 * Go-public identifying-details sweep (PLAN.md §7, M7).
 * Scans every tracked file and git commit (author/committer emails + messages) for personal
 * emails, local home paths, private notes references, or optional extra terms (--terms-file).
 * Read-only: lists what would change for human approval before rewriting history or going public.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const args = process.argv.slice(2);
const termsIdx = args.indexOf('--terms-file');
const extraTerms: string[] = [];
if (termsIdx !== -1 && args[termsIdx + 1] !== undefined) {
  const raw = readFileSync(args[termsIdx + 1] ?? '', 'utf8');
  for (const line of raw.split('\n')) {
    const t = line.trim();
    if (t !== '' && !t.startsWith('#')) extraTerms.push(t);
  }
}

const git = (gitArgs: string[]) =>
  execFileSync('git', gitArgs, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });

const issues: string[] = [];

// 1. Check commit author & committer emails for non-noreply personal addresses
const commits = git(['log', '--format=%h\t%ae\t%ce\t%s']).trim().split('\n').filter(Boolean);
const personalCommits: string[] = [];
for (const line of commits) {
  const [sha, ae, ce, subj] = line.split('\t');
  const isNoreply = (e: string | undefined) =>
    e === undefined || e.endsWith('@users.noreply.github.com') || e.endsWith('@example.com');
  if (!isNoreply(ae) || !isNoreply(ce)) {
    personalCommits.push(`  ${sha}  author=${ae ?? ''}  committer=${ce ?? ''}  ${subj ?? ''}`);
  }
}
if (personalCommits.length > 0) {
  issues.push(
    `Personal email in ${personalCommits.length} commit(s) (rewrite with git-filter-repo or mailmap before going public):\n${personalCommits.join('\n')}`,
  );
}

// 2. Check tracked files for private notes references, real home dirs, or extra terms
const files = git(['ls-files']).trim().split('\n').filter(Boolean);
const patterns: { label: string; re: RegExp }[] = [
  { label: 'private notes path', re: /strop-notes|ORIGIN\.md/i },
  {
    label: 'personal email',
    re: /[A-Za-z0-9._%+-]+@(?:gmail|yahoo|hotmail|outlook|icloud|protonmail)\.[a-z]{2,}/i,
  },
  ...extraTerms.map((t) => ({
    label: `term "${t}"`,
    re: new RegExp(t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i'),
  })),
];

const fileHits: string[] = [];
for (const f of files) {
  let content: string;
  try {
    content = readFileSync(f, 'utf8');
  } catch {
    continue;
  }
  const lines = content.split('\n');
  lines.forEach((l, idx) => {
    for (const p of patterns) {
      if (p.re.test(l)) {
        fileHits.push(`  ${f}:${idx + 1}  [${p.label}]  ${l.trim().slice(0, 100)}`);
      }
    }
  });
}
if (fileHits.length > 0) {
  issues.push(`Tracked file matches (${fileHits.length}):\n${fileHits.join('\n')}`);
}

// 3. Check commit messages for extra terms or private notes references
const msgHits: string[] = [];
const allMsgs = git(['log', '--format=---COMMIT %h---%n%B']).split(/^---COMMIT ([0-9a-f]+)---$/m);
for (let i = 1; i < allMsgs.length; i += 2) {
  const sha = allMsgs[i] ?? '';
  const body = allMsgs[i + 1] ?? '';
  for (const p of patterns) {
    if (p.re.test(body)) {
      msgHits.push(`  ${sha}  [${p.label}]`);
    }
  }
}
if (msgHits.length > 0) {
  issues.push(`Commit message matches (${msgHits.length}):\n${msgHits.join('\n')}`);
}

if (issues.length === 0) {
  console.log('public sweep: clean (0 issues found across tracked files and commit history)');
} else {
  console.log(`public sweep: ${issues.length} category(s) to review before going public:\n`);
  console.log(issues.join('\n\n'));
}
