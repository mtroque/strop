/**
 * The ladder and registry commands (PLAN.md §2, Fix proposals; §3): propose, approve, apply,
 * adopt, baseline, rules. Only `apply`, after confirmation, writes outside .strop/.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import type { Command } from 'commander';
import { InvalidArgumentError } from 'commander';
import { stringify } from 'yaml';
import { loadConfig } from '../config.js';
import type { Finding } from '../detect/finding.js';
import { readLatestFindings } from '../detect/store.js';
import { Repo } from '../git/repo.js';
import { readLinks } from '../git/store.js';
import { applyChanges, renderAll, unifiedDiff } from '../ladder/ops.js';
import { lintWiring } from '../ladder/wiring.js';
import { blockExamples, weakerHook } from '../ladder/weaker.js';
import { humanApproval, stamp, terminalIo, type Approval } from '../registry/approval.js';
import {
  approvedRule,
  buildProposal,
  clustersOf,
  proposalsDir,
  readProposal,
  takenIds,
  writeProposal,
  type Proposal,
} from '../ladder/proposal.js';
import { defaultExposure, fittingRungs, recurrenceFor, type Cluster } from '../ladder/templates.js';
import { measureBaseline } from '../measure/baseline.js';
import { isFalsePositive, readLabels } from '../measure/labels.js';
import {
  RUNG_NAMES,
  Rung,
  nextId,
  readRule,
  readRules,
  today,
  writeRule,
  type Rule,
} from '../registry/rule.js';
import { loadSessions } from './findings.js';
import { measureContext } from './report.js';

interface Common {
  project: string;
  dataDir?: string;
}

function paths(flags: Common): { project: string; dataDir: string } {
  const project = resolve(flags.project);
  return { project, dataDir: resolve(flags.dataDir ?? join(project, '.strop')) };
}

function latestFindings(dataDir: string, cmd: Command): Finding[] {
  const latest = readLatestFindings(dataDir);
  if (latest === undefined)
    cmd.error(`error: no findings in ${dataDir}; run \`strop findings\` first`);
  return latest.findings;
}

/** The latest findings, without those hand-labeled false positives: they are no evidence. */
function evidenceFindings(project: string, dataDir: string, cmd: Command): Finding[] {
  const findings = latestFindings(dataDir, cmd);
  try {
    const labels = readLabels(project, loadConfig(project).measure.labels);
    return findings.filter((f) => !isFalsePositive(labels, f));
  } catch (e) {
    return cmd.error(`error: ${e instanceof Error ? e.message : String(e)}`);
  }
}

function instructionFile(project: string): string {
  if (existsSync(join(project, 'CLAUDE.md'))) return 'CLAUDE.md';
  if (existsSync(join(project, 'AGENTS.md'))) return 'AGENTS.md';
  return 'CLAUDE.md';
}

function contextFor(project: string, dataDir: string) {
  const config = loadConfig(project);
  const defaultBranch =
    config.git.defaultBranch ??
    readLinks(dataDir)?.defaultBranch ??
    Repo.find(project)?.defaultBranch() ??
    'main';
  return {
    defaultBranch,
    checks: config.detect.checks.map((c) => ({ kind: c.kind, regex: c.regex, flags: c.flags })),
    instructionFile: instructionFile(project),
  };
}

/** For a weakening change, a human approval, or exit with why there is none. */
async function approvalFor(
  weakens: string | undefined,
  ruleId: string,
  what: string,
  by: string,
  cmd: Command,
): Promise<Approval | undefined> {
  if (weakens === undefined) return undefined;
  console.log(`${ruleId}: this change weakens the rule: ${weakens}`);
  const a = await humanApproval(ruleId, what, by, terminalIo());
  if ('refused' in a) return cmd.error(`error: ${a.refused}`);
  return a;
}

/** The hook a proposal would write, if it writes one over the rule's installed hook. */
function newHook(
  p: Proposal,
  rule: Rule,
): { path: string; content: string; corpus: string[] } | undefined {
  if (rule.artifact.kind !== 'claude-code-hook') return undefined;
  const op = p.ops.find((o) => o.op === 'create' && o.path === rule.artifact.path);
  if (op?.op !== 'create') return undefined;
  const test = p.ops.find((o) => o.op === 'create' && o.path.endsWith('.test.mjs'));
  return {
    path: op.path,
    content: op.content,
    corpus: blockExamples(test?.op === 'create' ? test.content : undefined),
  };
}

/** How applying the proposal would weaken the installed rule, if it would. */
function weakerChange(p: Proposal, rule: Rule, project: string): string | undefined {
  const hook = newHook(p, rule);
  if (hook === undefined) return undefined;
  const cmd = weakerHook(project, hook.path, hook.content, hook.corpus);
  return cmd !== undefined
    ? `the new hook lets \`${cmd}\` through, which the installed one blocks`
    : undefined;
}

/** How approving the proposal would weaken the rule it replaces, if it would. */
function weakening(p: Proposal, existing: Rule, project: string): string | undefined {
  if (p.rung > existing.rung)
    return `it moves the rule from rung ${existing.rung} to the softer rung ${p.rung}`;
  return weakerChange(p, existing, project);
}

function isoTime(v: string): string {
  const t = Date.parse(v);
  if (Number.isNaN(t))
    throw new InvalidArgumentError('must be an ISO time, e.g. 2026-11-23T14:05:00Z');
  return new Date(t).toISOString();
}

/** The path patterns a rule's exposure lists, for finding a file it covers. */
function exposurePaths(r: Rule): RegExp[] {
  return r.exposure.any.flatMap((e) => ('path' in e ? [new RegExp(e.path)] : []));
}

function rung(v: string): Rung {
  const r = Rung.safeParse(Number(v));
  if (!r.success) throw new InvalidArgumentError('must be 1 to 5');
  return r.data;
}

/** The cluster a target names: a finding id, a cluster key ("verify-bypass/no-verify"), or a detector. */
function pickCluster(
  clusters: Map<string, Cluster>,
  target: string,
  findings: Finding[],
  cmd: Command,
): Cluster {
  const byFinding = findings.find((f) => f.id === target);
  if (byFinding !== undefined) {
    for (const c of clusters.values()) if (c.findings.includes(byFinding)) return c;
  }
  const exact = clusters.get(target);
  if (exact !== undefined) return exact;
  const prefixed = [...clusters.entries()].filter(
    ([k]) => k === target || k.startsWith(`${target}/`),
  );
  if (prefixed.length === 1 && prefixed[0] !== undefined) return prefixed[0][1];
  if (prefixed.length > 1) {
    cmd.error(
      `error: "${target}" matches ${prefixed.length} clusters; pick one: ${prefixed.map(([k]) => k).join(', ')}`,
    );
  }
  return cmd.error(`error: no finding or cluster "${target}"; run \`strop propose\` to list them`);
}

export function registerLadder(program: Command): void {
  program
    .command('propose')
    .description(
      'propose the strongest fix that fits a cluster of findings (lists clusters without a target)',
    )
    .argument('[target]', 'a finding id, a cluster ("verify-bypass/no-verify") or a detector')
    .option('--promote <rule>', 'propose a harder rung for an existing rule')
    .option('--refresh <rule>', "regenerate a rule's files at its rung from the current templates")
    .option('--rung <n>', 'choose a rung below the first that fits (needs --reason)', rung)
    .option('--reason <text>', 'why a lower rung than the first that fits')
    .option('--project <dir>', 'the project the fix is for', '.')
    .option('--data-dir <dir>', 'where Strop keeps its data (default: <project>/.strop)')
    .action(
      (
        target: string | undefined,
        flags: Common & { promote?: string; refresh?: string; rung?: Rung; reason?: string },
        cmd: Command,
      ) => {
        const { project, dataDir } = paths(flags);
        const findings = evidenceFindings(project, dataDir, cmd);
        const clusters = clustersOf(findings);
        if (flags.refresh !== undefined) flags.promote = flags.refresh;
        if (target === undefined && flags.promote === undefined) {
          const rows = [...clusters.entries()].sort(([a], [b]) => a.localeCompare(b));
          for (const [key, c] of rows) {
            const fits = fittingRungs(c);
            const high = c.findings.filter((f) => f.severity === 'high').length;
            console.log(
              `${key.padEnd(44)} ${String(c.findings.length).padStart(3)} findings (${high} high)  fits rungs ${fits.join(', ')}  → rung ${fits[0] ?? '-'} (${RUNG_NAMES[fits[0] ?? 5]})`,
            );
          }
          console.log(
            `\n${clusters.size} clusters; propose one with \`strop propose <cluster|finding>\``,
          );
          return;
        }

        let cluster: Cluster;
        let promotes: Rule | undefined;
        if (flags.promote !== undefined) {
          promotes = readRule(dataDir, flags.promote);
          if (promotes === undefined) cmd.error(`error: no rule ${flags.promote} in ${dataDir}`);
          const match = promotes.recurrence.match;
          const fs = findings.filter(
            (f) =>
              f.detector === promotes?.recurrence.detector &&
              Object.entries(match).every(([k, v]) => f.facts?.[k] === v),
          );
          cluster = { detector: promotes.recurrence.detector, facts: { ...match }, findings: fs };
        } else {
          cluster = pickCluster(clusters, target ?? '', findings, cmd);
        }

        const taken = takenIds(dataDir);
        const proposal = (() => {
          try {
            return buildProposal({
              cluster,
              ruleId: promotes?.id ?? nextId('R', taken),
              proposalId: nextId('P', taken),
              rung: flags.rung,
              reason: flags.reason,
              promotes,
              refresh: flags.refresh !== undefined,
              context: contextFor(project, dataDir),
            });
          } catch (e) {
            return cmd.error(`error: ${e instanceof Error ? e.message : String(e)}`);
          }
        })();
        const dir = writeProposal(dataDir, proposal, project, findings);
        console.log(
          `${proposal.id}: rule ${proposal.rule.id}, rung ${proposal.rung} (${RUNG_NAMES[proposal.rung]})` +
            (proposal.promotes !== null
              ? `, ${proposal.refresh === true ? 'regenerating' : 'promoting'} ${proposal.promotes}`
              : '') +
            `: ${proposal.rule.title}`,
        );
        console.log(
          `  rungs that fit: ${proposal.fits.join(', ')}; evidence: ${proposal.findings.length} findings`,
        );
        for (const o of proposal.ops) console.log(`  ${o.op.padEnd(13)} ${o.path}`);
        console.log(
          `  wrote ${dir}/ (proposal.yaml, README.md, patch.diff, files/); nothing outside .strop/`,
        );
        console.log(
          `next: review ${join(dir, 'patch.diff')}, then \`strop approve ${proposal.id}\``,
        );
      },
    );

  program
    .command('approve')
    .description('approve a proposal: it becomes an active rule in .strop/rules/')
    .argument('<proposal>', 'proposal id, e.g. P-0001')
    .option('--by <name>', 'who approved it', 'owner')
    .option('--project <dir>', 'the project', '.')
    .option('--data-dir <dir>', 'where Strop keeps its data (default: <project>/.strop)')
    .action(async (id: string, flags: Common & { by: string }, cmd: Command) => {
      const { project, dataDir } = paths(flags);
      const p = readProposal(dataDir, id);
      if (p === undefined) cmd.error(`error: no proposal ${id} in ${dataDir}`);
      if (p.status !== 'open') cmd.error(`error: ${id} is already ${p.status}`);
      const existing = p.promotes !== null ? readRule(dataDir, p.promotes) : undefined;
      const weakens = existing !== undefined ? weakening(p, existing, project) : undefined;
      const approval = await approvalFor(weakens, p.rule.id, 'approve it', flags.by, cmd);
      const rule = approvedRule(p, existing, flags.by);
      const last = rule.history.pop();
      if (last !== undefined) rule.history.push(stamp(last, weakens, approval));
      const file = writeRule(dataDir, rule);
      saveStatus(dataDir, p, 'approved');
      const verb =
        existing === undefined ? 'added' : p.refresh === true ? 'regenerated' : 'promoted';
      console.log(
        `${rule.id} ${verb}: rung ${rule.rung} (${RUNG_NAMES[rule.rung]}), state ${rule.state}: ${rule.title}`,
      );
      console.log(`  wrote ${file}`);
      console.log(
        `next: \`strop apply ${rule.id}\` shows the changes to the project and writes them after you confirm`,
      );
    });

  program
    .command('apply')
    .description("show an approved rule's changes to the project and write them after confirmation")
    .argument('<id>', 'rule id (R-0001) or proposal id (P-0001)')
    .option('--yes', 'apply without asking (after reviewing the diff)')
    .option(
      '--landed <time>',
      'when the check took effect, if not now (ISO time; for changes applied earlier or by hand)',
      isoTime,
    )
    .option('--project <dir>', 'the project to change', '.')
    .option('--data-dir <dir>', 'where Strop keeps its data (default: <project>/.strop)')
    .action(
      async (id: string, flags: Common & { yes?: boolean; landed?: string }, cmd: Command) => {
        const { project, dataDir } = paths(flags);
        const rule = id.startsWith('R-') ? readRule(dataDir, id) : undefined;
        const pid = rule?.proposal ?? id;
        const p = readProposal(dataDir, pid);
        if (p === undefined) cmd.error(`error: no proposal for ${id} in ${dataDir}`);
        if (p.status === 'open')
          cmd.error(`error: ${p.id} is not approved yet; \`strop approve ${p.id}\` first`);
        let applyApproval: Approval | undefined;
        const changes = renderAll(p.ops, project);
        const current = readRule(dataDir, p.rule.id);
        const weakens = current !== undefined ? weakerChange(p, current, project) : undefined;
        if (changes.length === 0) {
          console.log(`${p.rule.id}: the project already has these changes; nothing to write`);
        } else {
          console.log(unifiedDiff(changes));
          if (flags.yes !== true) {
            if (!process.stdin.isTTY)
              cmd.error('error: not a terminal; review the diff above, then rerun with --yes');
            const rl = createInterface({ input: process.stdin, output: process.stdout });
            const answer = await rl.question(
              `Write these ${changes.length} files into ${project}? [y/N] `,
            );
            rl.close();
            if (!/^y(es)?$/i.test(answer.trim())) {
              console.log('not applied');
              return;
            }
          }
          // A change that weakens the rule needs a human, whatever --yes says.
          applyApproval = await approvalFor(weakens, p.rule.id, 'apply it', 'owner', cmd);
          applyChanges(changes, project);
          saveStatus(dataDir, p, 'applied');
          console.log(
            `applied ${p.id} (rule ${p.rule.id}): ${changes.map((c) => c.path).join(', ')}`,
          );
        }
        const r = readRule(dataDir, p.rule.id);
        if (r === undefined) return;
        const landed = flags.landed ?? new Date().toISOString();
        const history = [...r.history];
        if (changes.length > 0)
          history.push(
            stamp(
              { date: today(), state: r.state, note: `applied ${p.id}` },
              weakens,
              applyApproval,
            ),
          );
        let next: Rule = { ...r, history };
        if (r.artifact.eslint_rule !== undefined) {
          const w = lintWiring(project, r.artifact.eslint_rule, exposurePaths(r));
          if (w.wired && r.state === 'unwired') {
            next = {
              ...next,
              state: 'active',
              landed,
              history: [...history, { date: today(), state: 'active', note: `wired: ${w.detail}` }],
            };
            console.log(`${r.id} is active: ${w.detail}`);
          } else if (!w.wired) {
            next = { ...next, state: 'unwired' };
            if (r.state !== 'unwired')
              next.history = [...history, { date: today(), state: 'unwired', note: w.detail }];
            console.log(`${r.id} is not active yet (unwired): ${w.detail}.`);
            for (const n of p.notes.slice(0, 3)) console.log(`  ${n}`);
            console.log(`Then run \`strop apply ${r.id}\` again to check.`);
          }
        } else if (
          // Regenerating a rule at its own rung (--refresh) is not a new check: keep when it landed.
          (changes.length > 0 && p.refresh !== true) ||
          r.landed === undefined ||
          flags.landed !== undefined
        ) {
          next = { ...next, landed };
        }
        writeRule(dataDir, next);
      },
    );

  program
    .command('adopt')
    .description(
      'register an instruction-file rule written by hand as a rung-5 rule, with evidence',
    )
    .requiredOption('--id <rule>', 'its id, as in its strop:soft marker (R-0001)')
    .requiredOption(
      '--pattern <cluster>',
      'the findings it is about: a detector or cluster ("masked-failure")',
    )
    .requiredOption('--title <text>', 'a short title')
    .option('--file <path>', 'the instruction file holding the marker', 'CLAUDE.md')
    .option('--by <name>', 'who approved it', 'owner')
    .option('--project <dir>', 'the project', '.')
    .option('--data-dir <dir>', 'where Strop keeps its data (default: <project>/.strop)')
    .action(
      (
        flags: Common & { id: string; pattern: string; title: string; file: string; by: string },
        cmd: Command,
      ) => {
        const { project, dataDir } = paths(flags);
        if (readRule(dataDir, flags.id) !== undefined)
          cmd.error(`error: ${flags.id} is already registered`);
        const marker = `strop:soft rule:${flags.id}`;
        const text = existsSync(join(project, flags.file))
          ? readFileSync(join(project, flags.file), 'utf8')
          : '';
        if (!text.includes(marker))
          cmd.error(`error: ${flags.file} has no <!-- ${marker} --> marker`);
        const findings = evidenceFindings(project, dataDir, cmd);
        const [detector = '', ...rest] = flags.pattern.split('/');
        const fs = findings.filter(
          (f) =>
            [f.detector, ...Object.values(f.facts ?? {})]
              .join('/')
              .startsWith([detector, ...rest].join('/')) && f.detector === detector,
        );
        const cluster: Cluster = {
          detector,
          facts: recurrenceFor({ detector, facts: fs[0]?.facts ?? {}, findings: [] }).match,
          findings: fs,
        };
        const ctx = { ...contextFor(project, dataDir), ruleId: flags.id };
        const rule: Rule = {
          id: flags.id,
          title: flags.title,
          pattern: flags.pattern,
          rung: 5,
          soft: true,
          why_not_higher: 'written by hand before Strop had a registry; adopted as it stands',
          added: today(),
          approved_by: flags.by,
          proposal: null,
          evidence: fs.slice(0, 20).map((f) => ({
            finding: f.id,
            event: f.evidence[0]?.event ?? f.session,
            ...(f.evidence[0]?.sha256 !== undefined ? { sha256: f.evidence[0].sha256 } : {}),
          })),
          artifact: { kind: 'instruction', path: flags.file },
          exposure: { any: defaultExposure(cluster, ctx) },
          recurrence: recurrenceFor(cluster),
          stopped_when: { min_exposed: 5, max_recurrences: 0 },
          instruction: { file: flags.file, marker },
          promotion_attempts: [],
          state: 'active',
          history: [
            stamp(
              { date: today(), state: 'active', rung: 5, note: 'adopted' },
              undefined,
              undefined,
            ),
          ],
        };
        console.log(
          `${rule.id} adopted: rung 5 (instruction rule), ${fs.length} findings as evidence; wrote ${writeRule(dataDir, rule)}`,
        );
      },
    );

  program
    .command('baseline')
    .description(
      "record a rule's recurrence per exposed session before its check landed, for `strop report`",
    )
    .argument('<rule>', 'rule id')
    .option('--note <text>', 'what the baseline covers')
    .option('--project <dir>', 'the project', '.')
    .option('--data-dir <dir>', 'where Strop keeps its data (default: <project>/.strop)')
    .action((id: string, flags: Common & { note?: string }, cmd: Command) => {
      const { project, dataDir } = paths(flags);
      const rule = readRule(dataDir, id);
      if (rule === undefined) cmd.error(`error: no rule ${id} in ${dataDir}`);
      const sessions = loadSessions(dataDir);
      if (sessions.length === 0) cmd.error('error: no scanned sessions; run `strop scan` first');
      const findings = latestFindings(dataDir, cmd);
      const ctx = (() => {
        try {
          return measureContext(project, dataDir);
        } catch (e) {
          return cmd.error(`error: ${e instanceof Error ? e.message : String(e)}`);
        }
      })();
      const baseline = measureBaseline(rule, sessions, findings, ctx, flags.note);
      writeRule(dataDir, { ...rule, baseline });
      const raw = baseline.raw;
      console.log(
        `${id} baseline over ${baseline.sessions} session${baseline.sessions === 1 ? '' : 's'}${rule.landed !== undefined ? ' before it landed' : ''}: ` +
          `${baseline.sessions_with_recurrence} of ${baseline.exposed_sessions} exposed sessions had the problem (${Math.round(baseline.rate * 100)}%); ` +
          `${baseline.recurring_calls} of ${baseline.exposed_calls} exposed calls (${Math.round(baseline.call_rate * 100)}%)` +
          (raw !== undefined && raw.false_positives > 0
            ? `; ${raw.recurrences} findings before removing ${raw.false_positives} labeled false positives`
            : ''),
      );
    });

  program
    .command('rules')
    .description('list the rules in the registry')
    .option('--project <dir>', 'the project', '.')
    .option('--data-dir <dir>', 'where Strop keeps its data (default: <project>/.strop)')
    .action((flags: Common) => {
      const { dataDir } = paths(flags);
      const rules = readRules(dataDir);
      if (rules.length === 0) console.log('no rules');
      for (const r of rules) {
        console.log(
          `${r.id}  rung ${r.rung} ${RUNG_NAMES[r.rung].padEnd(22)} ${r.state.padEnd(9)} ${r.pattern.padEnd(32)} ${r.title}`,
        );
        if (r.state === 'unwired') {
          const last = [...r.history].reverse().find((h) => h.state === 'unwired');
          console.log(
            `         not active: ESLint does not enable ${r.artifact.eslint_rule ?? 'the rule'}${last?.note !== undefined ? ` (${last.note})` : ''}.`,
          );
          console.log(
            `         Add the snippet from .strop/proposals/${r.proposal ?? '?'}/README.md to eslint.config, then \`strop apply ${r.id}\`.`,
          );
        }
      }
    });
}

function saveStatus(dataDir: string, p: Proposal, status: Proposal['status']): void {
  writeFileSync(
    join(proposalsDir(dataDir), p.id, 'proposal.yaml'),
    stringify({ ...p, status }, { lineWidth: 100 }),
  );
}
