import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import type { Command } from 'commander';
import { InvalidArgumentError } from 'commander';
import type { Session } from '../adapters/types.js';
import { detectConfig, loadConfig, redactPatterns } from '../config.js';
import { Severity } from '../detect/finding.js';
import { detectAll, detectors } from '../detect/index.js';
import { formatCounts, formatFindings, severityAtLeast } from '../detect/report.js';
import { applyEvidenceMode, writeFindings } from '../detect/store.js';
import { gitLookup } from '../git/context.js';
import { readLinks } from '../git/store.js';
import { makeAuditRedactor } from '../judge/audit.js';
import { createTransport } from '../judge/backends.js';
import {
  clusterCorrections,
  extractCorrectionCandidates,
  formatCorrectionCandidates,
} from '../judge/candidates.js';
import { formatJudgeStats, runJudge } from '../judge/index.js';
import type { JudgeBackend } from '../judge/types.js';
import { sessionsDir } from '../scan/store.js';

interface FindingsFlags {
  project: string;
  dataDir?: string;
  minSeverity: Severity;
  detector?: string[];
  session?: string;
  json?: boolean;
  width: number;
  judge?: boolean | string;
  cache: boolean;
  causeSummaries?: boolean;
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

function parseJudgeFlag(val: boolean | string | undefined, cmd: Command): JudgeBackend | null {
  if (val === undefined || val === false || val === 'off') return null;
  if (val === true || val === 'claude') return 'claude';
  if (val === 'api') return 'api';
  cmd.error(`error: unknown judge backend "${val}" (use claude or api)`);
}

export function registerFindings(program: Command): void {
  const names = [...detectors.map((d) => d.name), 'repeated-correction'];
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
    .option(
      '--judge [backend]',
      'run the optional LLM judge on redacted digests (default backend: claude; or api)',
    )
    .option('--no-cache', 'ignore cached judge verdicts')
    .option('--cause-summaries', 'ask the judge for cause summaries on high-severity findings')
    .action(async (flags: FindingsFlags, cmd: Command) => {
      const project = resolve(flags.project);
      const dataDir = resolve(flags.dataDir ?? join(project, '.strop'));
      const config = loadConfig(project);
      const judgeBackend = parseJudgeFlag(flags.judge, cmd);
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
      let all = applyEvidenceMode(
        detectAll(sessions, detect, detectors, gitLookup(links)),
        config.evidence,
      );

      const candidates = extractCorrectionCandidates(sessions);
      const { clusters } = clusterCorrections(candidates);
      let judgeSummary: string | undefined;

      if (judgeBackend !== null) {
        const transport = createTransport(judgeBackend);
        const redactor = makeAuditRedactor({
          patterns: redactPatterns(config),
          entropy: config.redact.entropy,
        });
        const judged = await runJudge({
          sessions,
          findings: all,
          clusters,
          links,
          dataDir,
          transport,
          redactor,
          useCache: flags.cache,
          causeSummaries: flags.causeSummaries,
        });
        all = applyEvidenceMode(judged.findings, config.evidence);
        judgeSummary = formatJudgeStats(judged.stats);
      }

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
      if (judgeSummary !== undefined) {
        console.log(judgeSummary);
      } else if (clusters.length > 0) {
        console.log('');
        console.log(formatCorrectionCandidates(clusters));
      }
    });
}
