import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import type { Command } from 'commander';
import { InvalidArgumentError } from 'commander';
import type { Session } from '../adapters/types.js';
import { detectConfig, loadConfig } from '../config.js';
import { Severity } from '../detect/finding.js';
import { detectAll, detectors } from '../detect/index.js';
import { formatCounts, formatFindings, severityAtLeast } from '../detect/report.js';
import { applyEvidenceMode, writeFindings } from '../detect/store.js';
import { gitLookup } from '../git/context.js';
import { readLinks } from '../git/store.js';
import { sessionsDir } from '../scan/store.js';

interface FindingsFlags {
  project: string;
  dataDir?: string;
  minSeverity: Severity;
  detector?: string[];
  session?: string;
  json?: boolean;
  width: number;
}

export function loadSessions(dataDir: string): Session[] {
  const dir = sessionsDir(dataDir);
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => f.endsWith('.json'))
    .sort()
    .map((f) => JSON.parse(readFileSync(join(dir, f), 'utf8')) as Session);
}

function severity(v: string): Severity {
  const r = Severity.safeParse(v);
  if (!r.success) throw new InvalidArgumentError('must be low, medium or high');
  return r.data;
}

function width(v: string): number {
  const n = Number(v);
  if (!Number.isInteger(n) || n < 40) throw new InvalidArgumentError('must be an integer ≥ 40');
  return n;
}

export function registerFindings(program: Command): void {
  const names = detectors.map((d) => d.name);
  program
    .command('findings')
    .description('run the detectors over the scanned sessions, store and print the findings')
    .option('--project <dir>', 'the project that was scanned', '.')
    .option('--data-dir <dir>', 'where scan results are (default: <project>/.strop)')
    .option(
      '--min-severity <level>',
      'only print findings at or above low, medium or high',
      severity,
      'low',
    )
    .option('--detector <name...>', `only print these detectors (${names.join(', ')})`)
    .option('--session <prefix>', 'only print findings from sessions whose id starts with this')
    .option('--json', 'print findings as JSON lines instead of a table')
    .option('-w, --width <n>', 'maximum line width of the table', width, 160)
    .action((flags: FindingsFlags, cmd: Command) => {
      const project = resolve(flags.project);
      const dataDir = resolve(flags.dataDir ?? join(project, '.strop'));
      const config = loadConfig(project);
      for (const d of flags.detector ?? []) {
        if (!names.includes(d))
          cmd.error(`error: unknown detector "${d}" (known: ${names.join(', ')})`);
      }
      const sessions = loadSessions(dataDir);
      if (sessions.length === 0)
        cmd.error(`error: no scanned sessions in ${dataDir}; run \`strop scan\` first`);

      const links = readLinks(dataDir);
      const detect = detectConfig(config);
      if (links !== undefined && config.git.defaultBranch === undefined) {
        detect.defaultBranch = links.defaultBranch;
      }
      const all = applyEvidenceMode(
        detectAll(sessions, detect, detectors, gitLookup(links)),
        config.evidence,
      );
      const date = new Date().toISOString().slice(0, 10);
      const file = writeFindings(dataDir, date, all);

      const prefix = flags.session;
      const shown = all.filter(
        (f) =>
          severityAtLeast(f, flags.minSeverity) &&
          (flags.detector === undefined || flags.detector.includes(f.detector)) &&
          (prefix === undefined ||
            f.session.startsWith(prefix) ||
            f.session.slice(f.session.indexOf(':') + 1).startsWith(prefix)),
      );
      if (flags.json === true) {
        for (const f of shown) console.log(JSON.stringify(f));
        return;
      }
      console.log(formatFindings(shown, flags.width));
      console.log('');
      const filtered = shown.length < all.length ? `; ${shown.length} shown` : '';
      console.log(`${formatCounts(all)}${filtered}`);
      const git =
        links === undefined
          ? 'no git links (scan without a repo)'
          : `git ${Object.values(links.sessions).flat().length} linked commits`;
      console.log(
        `sessions ${sessions.length}; ${git}; wrote ${relative(process.cwd(), file) || file}`,
      );
    });
}
