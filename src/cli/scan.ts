import { homedir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import type { Command } from 'commander';
import { adapters } from '../adapters/index.js';
import { loadConfig, redactPatterns } from '../config.js';
import { createRedactor } from '../redact/index.js';
import { scan } from '../scan/index.js';
import { formatScan } from '../scan/report.js';
import { writeScan } from '../scan/store.js';

interface ScanFlags {
  path?: string[];
  project: string;
  dataDir?: string;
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
    .action((flags: ScanFlags) => {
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
      const rel = relative(process.cwd(), dataDir);
      const shown = rel === '' ? '.' : rel.startsWith('..') ? redact(dataDir) : rel;
      const n = result.sessions.length;
      console.log(
        `wrote       ${shown}/sessions/ (${n} session${n === 1 ? '' : 's'}), ${shown}/scan.json`,
      );
    });
}
