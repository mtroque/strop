import { Command } from 'commander';
import { packageInfo } from '../version.js';
import { registerCheck } from './check.js';
import { registerDigest } from './digest.js';
import { registerFindings } from './findings.js';
import { registerLadder } from './ladder.js';
import { registerPlugin } from './plugin.js';
import { registerReport } from './report.js';
import { registerScan } from './scan.js';

export function createProgram(): Command {
  const { version } = packageInfo();
  const program = new Command()
    .name('strop')
    .description(
      'Audit coding-agent transcripts and git history for undisclosed workarounds, ' +
        'propose the strongest fix that fits, and measure whether it held.',
    )
    .version(version, '-v, --version', 'print the strop version');
  registerScan(program);
  registerDigest(program);
  registerFindings(program);
  registerCheck(program);
  registerLadder(program);
  registerReport(program);
  registerPlugin(program);
  return program;
}
