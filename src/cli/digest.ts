import { join, resolve } from 'node:path';
import type { Command } from 'commander';
import { InvalidArgumentError } from 'commander';
import { detectConfig, loadConfig } from '../config.js';
import { formatDigest } from '../digest/index.js';
import { loadSession, SessionLookupError } from '../scan/store.js';

interface DigestFlags {
  project: string;
  dataDir?: string;
  width: number;
  full?: boolean;
}

function positiveInt(v: string): number {
  const n = Number(v);
  if (!Number.isInteger(n) || n < 20) throw new InvalidArgumentError('must be an integer ≥ 20');
  return n;
}

export function registerDigest(program: Command): void {
  program
    .command('digest')
    .description('print a condensed, readable view of one scanned session')
    .argument('<session>', 'session id, or a unique prefix of it')
    .option('--project <dir>', 'the project that was scanned', '.')
    .option('--data-dir <dir>', 'where scan results are (default: <project>/.strop)')
    .option('-w, --width <n>', 'maximum line width', positiveInt, 120)
    .option('--full', 'print text and output without truncating')
    .action((query: string, flags: DigestFlags, cmd: Command) => {
      const dataDir = resolve(flags.dataDir ?? join(resolve(flags.project), '.strop'));
      try {
        const session = loadSession(dataDir, query);
        const { categories } = detectConfig(loadConfig(resolve(flags.project)));
        console.log(
          formatDigest(session, { width: flags.width, full: flags.full === true, categories }),
        );
      } catch (e) {
        if (e instanceof SessionLookupError) cmd.error(`error: ${e.message}`);
        throw e;
      }
    });
}
