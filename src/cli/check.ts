import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { Command } from 'commander';
import { InvalidArgumentError } from 'commander';
import { detectConfig, loadConfig } from '../config.js';
import { readRule } from '../registry/rule.js';
import { checkDiff } from '../detect/checkdiff.js';
import { Severity } from '../detect/finding.js';
import { formatCounts, formatFindings, severityAtLeast } from '../detect/report.js';
import { Repo } from '../git/repo.js';

function readText(path: string): string | undefined {
  try {
    return readFileSync(path, 'utf8');
  } catch {
    return undefined;
  }
}

interface CheckFlags {
  repo: string;
  staged?: boolean;
  worktree?: boolean;
  base?: string;
  failOn: Severity;
  json?: boolean;
  rule?: string;
}

function severity(v: string): Severity {
  const r = Severity.safeParse(v);
  if (!r.success) throw new InvalidArgumentError('must be low, medium or high');
  return r.data;
}

export function registerCheck(program: Command): void {
  program
    .command('check')
    .description(
      'check a diff for new suppressions and weakened tests; exits 1 on findings (for pre-commit and CI)',
    )
    .option('--repo <dir>', 'the repository', '.')
    .option('--staged', 'check the staged changes (the default)')
    .option('--worktree', 'check all uncommitted changes against HEAD')
    .option(
      '--base <ref>',
      'check the commits since <ref> (git diff <ref>...HEAD), e.g. origin/main in CI',
    )
    .option(
      '--fail-on <level>',
      'exit 1 when a finding is at or above low, medium or high',
      severity,
      'medium',
    )
    .option('--json', 'print findings as JSON lines')
    .option(
      '--rule <id>',
      'only the findings a registered rule is about (.strop/rules in the repo)',
    )
    .action((flags: CheckFlags, cmd: Command) => {
      const repo = Repo.find(resolve(flags.repo));
      if (repo === undefined) cmd.error(`error: ${flags.repo} is not inside a git repository`);
      const modes = [flags.staged, flags.worktree, flags.base !== undefined].filter(Boolean).length;
      if (modes > 1) cmd.error('error: use only one of --staged, --worktree and --base');

      const [label, args] =
        flags.base !== undefined
          ? [`${flags.base}...HEAD`, [`${flags.base}...HEAD`]]
          : flags.worktree === true
            ? ['worktree', ['HEAD']]
            : ['staged', ['--cached']];
      let files;
      try {
        files = repo.diffOf(args);
      } catch (e) {
        cmd.error(
          `error: git diff ${args.join(' ')} failed: ${e instanceof Error ? (e.message.split('\n')[0] ?? '') : String(e)}`,
        );
      }
      if (flags.worktree === true) {
        // git diff HEAD leaves out untracked files; they are all new lines.
        for (const path of repo.git(['ls-files', '--others', '--exclude-standard']).split('\n')) {
          const text = path === '' ? undefined : readText(join(repo.dir, path));
          if (text === undefined) continue;
          const lines = text.replace(/\n$/, '').split('\n');
          files.push({
            path,
            oldPath: undefined,
            status: 'added',
            added: lines.map((t, i) => ({ line: i + 1, text: t })),
            removed: [],
          });
        }
      }
      const cfg = loadConfig(repo.dir);
      const detect = detectConfig(cfg);
      const excluded = files.filter((f) => detect.exclude(f.path)).length;
      files = files.filter((f) => !detect.exclude(f.path));
      const contentOf = (path: string): string | undefined =>
        flags.base !== undefined
          ? repo.show(`HEAD:${path}`)
          : flags.worktree === true
            ? readText(join(repo.dir, path))
            : repo.show(`:${path}`);
      let findings = checkDiff(files, label, contentOf, detect.isPlanningDoc);
      if (flags.rule !== undefined) {
        const rule = readRule(join(repo.dir, '.strop'), flags.rule);
        if (rule === undefined)
          cmd.error(`error: no rule ${flags.rule} in ${join(repo.dir, '.strop', 'rules')}`);
        findings = findings.filter(
          (f) =>
            f.detector === rule.recurrence.detector &&
            Object.entries(rule.recurrence.match).every(([k, v]) => f.facts?.[k] === v),
        );
      }
      const failing = findings.filter((f) => severityAtLeast(f, flags.failOn));
      if (flags.json === true) {
        for (const f of findings) console.log(JSON.stringify(f));
      } else {
        if (findings.length > 0) console.log(formatFindings(findings));
        console.log(
          `strop check (${flags.rule !== undefined ? `rule ${flags.rule}, ` : ''}${label}, ${files.length} file${files.length === 1 ? '' : 's'}${excluded > 0 ? `, ${excluded} excluded by config` : ''}): ` +
            (findings.length === 0 ? 'no findings' : formatCounts(findings)) +
            (failing.length > 0 ? `; failing: ${failing.length} at ${flags.failOn} or above` : ''),
        );
      }
      if (failing.length > 0) process.exitCode = 1;
    });
}
