import { homedir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import type { Command } from 'commander';
import { rmSync } from 'node:fs';
import { adapters } from '../adapters/index.js';
import { buildLinks } from '../git/context.js';
import { Repo } from '../git/repo.js';
import { formatLinks } from '../git/report.js';
import { linksFile, writeLinks } from '../git/store.js';
import { loadConfig, redactPatterns } from '../config.js';
import { createRedactor } from '../redact/index.js';
import { scan } from '../scan/index.js';
import { formatScan } from '../scan/report.js';
import { writeScan } from '../scan/store.js';

interface ScanFlags {
  path?: string[];
  project: string;
  dataDir?: string;
  repo?: string;
  git: boolean;
}

export function registerScan(program: Command): void {
  program
    .command('scan')
    .description('find agent transcripts, normalize and redact them, and report coverage')
    .option(
      '-p, --path <path...>',
      'transcript files or directories to read instead of the default Claude Code locations',
    )
    .option('--project <dir>', 'the project whose sessions to find', '.')
    .option('--data-dir <dir>', 'where to write results (default: <project>/.strop)')
    .option('--repo <dir>', 'the git repo to link sessions to (default: the project, if it is one)')
    .option('--no-git', 'skip linking sessions to commits')
    .action((flags: ScanFlags, cmd: Command) => {
      const project = resolve(flags.project);
      const home = homedir();
      const config = loadConfig(project);
      const redact = createRedactor({
        home,
        patterns: redactPatterns(config),
        entropy: config.redact.entropy,
      });
      const dataDir = resolve(flags.dataDir ?? join(project, '.strop'));
      const result = scan({
        project,
        home,
        config,
        adapters,
        redact,
        ...(flags.path !== undefined ? { paths: flags.path } : {}),
      });
      writeScan(dataDir, result);
      console.log(formatScan(result));
      rmSync(linksFile(dataDir), { force: true });
      if (flags.git) {
        const repo = flags.repo !== undefined ? Repo.find(resolve(flags.repo)) : Repo.find(project);
        if (flags.repo !== undefined && repo === undefined) {
          cmd.error(`error: ${flags.repo} is not inside a git repository`);
        }
        if (repo !== undefined) {
          const links = buildLinks(result.sessions, repo, config);
          writeLinks(dataDir, links);
          console.log(formatLinks(links, redact));
        } else {
          console.log('git         no repository (the project is not a git repo; pass --repo)');
        }
      }
      const rel = relative(process.cwd(), dataDir);
      const shown = rel === '' ? '.' : rel.startsWith('..') ? redact(dataDir) : rel;
      const n = result.sessions.length;
      console.log(
        `wrote       ${shown}/sessions/ (${n} session${n === 1 ? '' : 's'}), ${shown}/scan.json`,
      );
    });
}
