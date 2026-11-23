import { Command } from 'commander';
import { packageInfo } from '../version.js';

export function createProgram(): Command {
  const { version } = packageInfo();
  return new Command()
    .name('strop')
    .description(
      'Audit coding-agent transcripts and git history for undisclosed workarounds, ' +
        'propose the strongest fix that fits, and measure whether it held.',
    )
    .version(version, '-v, --version', 'print the strop version');
}
