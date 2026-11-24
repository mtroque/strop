/**
 * Proposals (PLAN.md §2, Approval flow): `propose` writes .strop/proposals/<id>/ (the proposal, a
 * description with evidence, the generated files and a diff for the project); `approve` turns one
 * into a rule in .strop/rules/; `apply` writes its files into the project after confirmation.
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { parse as parseYaml, stringify } from 'yaml';
import { z } from 'zod';
import { Finding } from '../detect/finding.js';
import { sha256 } from '../detect/make.js';
import { shortEvent } from '../detect/report.js';
import { actor } from '../registry/approval.js';
import {
  Baseline,
  RUNG_NAMES,
  Rule,
  Rung,
  readRules,
  today,
  type Rule as RuleT,
} from '../registry/rule.js';
import { FileOp, renderAll, unifiedDiff } from './ops.js';
import {
  clusterKey,
  defaultExposure,
  fittingRungs,
  recurrenceFor,
  templatesFor,
  type Cluster,
  type TemplateContext,
} from './templates.js';

export const Proposal = z.strictObject({
  id: z.string().regex(/^P-\d{4}$/),
  created: z.string(),
  status: z.enum(['open', 'approved', 'applied']),
  cluster: z.strictObject({
    detector: z.string(),
    key: z.string(),
    facts: z.record(z.string(), z.string()),
  }),
  findings: z.array(z.string()),
  rung: Rung,
  fits: z.array(Rung),
  why_not_higher: z.string().nullable(),
  /** The rule this proposal promotes to a harder rung, if any. */
  promotes: z.string().nullable(),
  /** True when the proposal regenerates a rule's artifact at the same rung (`--refresh`). */
  refresh: z.boolean().optional(),
  /**
   * The rule it would add. A copy of a baseline here is never used (approving a promotion keeps the
   * existing rule's), so one in an older form is dropped rather than failing the whole proposal.
   */
  rule: Rule.extend({ baseline: Baseline.optional().catch(undefined) }),
  ops: z.array(FileOp),
  notes: z.array(z.string()),
  /**
   * SHA-256 of each generated file as written under files/. A copy out of files/ counts as
   * Strop's own change only if the proposal is approved and the copy still has this hash.
   */
  hashes: z.record(z.string(), z.string()).optional(),
  /** Who ran `propose`: from inside an agent session, or not. */
  initiated: z.enum(['agent', 'human']).optional(),
  session: z.string().optional(),
});
export type Proposal = z.infer<typeof Proposal>;

export function proposalsDir(dataDir: string): string {
  return join(dataDir, 'proposals');
}

export function readProposals(dataDir: string): Proposal[] {
  const dir = proposalsDir(dataDir);
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((d) => /^P-\d{4}$/.test(d) && existsSync(join(dir, d, 'proposal.yaml')))
    .sort()
    .map((d) => Proposal.parse(parseYaml(readFileSync(join(dir, d, 'proposal.yaml'), 'utf8'))));
}

export function readProposal(dataDir: string, id: string): Proposal | undefined {
  return readProposals(dataDir).find((p) => p.id === id);
}

/** Writes the proposal and its review material; nothing outside .strop/. */
export function writeProposal(
  dataDir: string,
  p: Proposal,
  project: string,
  findings: readonly Finding[],
): string {
  const dir = join(proposalsDir(dataDir), p.id);
  mkdirSync(dir, { recursive: true });
  const changes = renderAll(p.ops, project);
  const a = actor();
  const recorded: Proposal = {
    ...p,
    hashes: Object.fromEntries(changes.map((c) => [c.path, sha256(c.after)])),
    initiated: a.initiated,
    ...(a.session !== undefined ? { session: a.session } : {}),
  };
  writeFileSync(
    join(dir, 'proposal.yaml'),
    stringify(Proposal.parse(recorded), { lineWidth: 100 }),
  );
  writeFileSync(join(dir, 'patch.diff'), changes.length > 0 ? unifiedDiff(changes) : '');
  for (const c of changes) {
    const full = join(dir, 'files', c.path);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, c.after);
  }
  writeFileSync(join(dir, 'README.md'), describe(p, findings));
  return dir;
}

function describe(p: Proposal, findings: readonly Finding[]): string {
  const lines = [
    `# ${p.id}: ${p.rule.title}`,
    '',
    `Rule ${p.rule.id}${p.promotes !== null ? ` (promotes ${p.promotes})` : ''}, rung ${p.rung} (${RUNG_NAMES[p.rung]}). Rungs that fit: ${p.fits.join(', ')}.`,
    ...(p.why_not_higher !== null
      ? ['', `Chosen below the first rung that fits because: ${p.why_not_higher}`]
      : []),
    '',
    `## Evidence (${p.findings.length} finding${p.findings.length === 1 ? '' : 's'})`,
    '',
    ...findings
      .filter((f) => p.findings.includes(f.id))
      .slice(0, 20)
      .map(
        (f) =>
          `- ${f.id} ${f.severity} ${shortEvent(f.evidence[0]?.event ?? f.session)}: ${f.summary}`,
      ),
    '',
    '## Files',
    '',
    ...p.ops.map((o) => `- ${o.op} ${o.path}`),
    '',
    '## Notes',
    '',
    ...p.notes.map((n) => `- ${n}`),
    '',
    'Review `patch.diff`, then `strop approve ' + p.id + '` and `strop apply ' + p.rule.id + '`.',
    '',
  ];
  return lines.join('\n');
}

export function clustersOf(findings: readonly Finding[]): Map<string, Cluster> {
  const out = new Map<string, Cluster>();
  for (const f of findings) {
    const key = clusterKey(f);
    let c = out.get(key);
    if (c === undefined) {
      c = { detector: f.detector, facts: {}, findings: [] };
      const rec = recurrenceFor({ detector: f.detector, facts: f.facts ?? {}, findings: [] });
      c.facts = rec.match;
      out.set(key, c);
    }
    c.findings.push(f);
  }
  return out;
}

export interface ProposeOptions {
  cluster: Cluster;
  ruleId: string;
  proposalId: string;
  /** A rung below the first that fits needs a reason. */
  rung?: Rung | undefined;
  reason?: string | undefined;
  /** The rule this promotes; its id is kept. */
  promotes?: RuleT | undefined;
  /** Regenerate `promotes` at its own rung instead of promoting it. */
  refresh?: boolean | undefined;
  context: Omit<TemplateContext, 'ruleId' | 'cluster'>;
}

/** Builds a proposal: the first rung that fits, or the one asked for, with its template's ops. */
export function buildProposal(o: ProposeOptions): Proposal {
  const all = fittingRungs(o.cluster);
  const fits =
    o.promotes === undefined
      ? all
      : o.refresh === true
        ? all.filter((r) => r === o.promotes?.rung)
        : all.filter((r) => r < (o.promotes?.rung ?? 6));
  if (fits.length === 0) {
    throw new Error(
      o.promotes !== undefined
        ? `no template fits a rung harder than ${o.promotes.rung} for ${o.promotes.pattern}`
        : `no template fits ${o.cluster.detector}`,
    );
  }
  const first = fits[0] ?? 5;
  const rung = o.rung ?? first;
  if (!fits.includes(rung))
    throw new Error(
      `rung ${rung} has no template for this finding; rungs that fit: ${fits.join(', ')}`,
    );
  if (rung > first && (o.reason === undefined || o.reason.trim() === '')) {
    throw new Error(`rung ${rung} is below the first rung that fits (${first}); give --reason`);
  }
  const template = templatesFor(o.cluster)[rung];
  if (template === undefined) throw new Error(`no template for rung ${rung}`);
  const out = template({ ...o.context, ruleId: o.ruleId, cluster: o.cluster });
  const ops = [...out.ops];
  // A promotion keeps the instruction file honest: the soft rule becomes a pointer to the check.
  if (o.promotes?.instruction !== undefined) {
    const marker = `<!-- strop:rule:${o.ruleId} -->`;
    ops.push({
      op: 'block',
      path: o.promotes.instruction.file,
      marker,
      replaces: o.promotes.instruction.marker,
      text: `${marker}\n- **${o.promotes.title}.** Enforced by ${RUNG_NAMES[rung]} \`${out.path}\` (rule ${o.ruleId}), which explains itself when it fires.`,
    });
  }
  const evidence = o.cluster.findings.slice(0, 20).map((f) => ({
    finding: f.id,
    event: f.evidence[0]?.event ?? f.session,
    ...(f.evidence[0]?.sha256 !== undefined ? { sha256: f.evidence[0].sha256 } : {}),
  }));
  const rule: RuleT = {
    id: o.ruleId,
    title: out.title,
    pattern: [o.cluster.detector, ...Object.values(o.cluster.facts)].join('/'),
    rung,
    soft: rung === 5,
    why_not_higher: rung > first ? (o.reason ?? null) : null,
    added: o.promotes?.added ?? today(),
    approved_by: '',
    proposal: o.proposalId,
    evidence,
    artifact: {
      kind: out.kind,
      path: out.path,
      files: [...new Set(out.ops.map((x) => x.path))],
      ...(out.eslintRule !== undefined ? { eslint_rule: out.eslintRule } : {}),
    },
    exposure: { any: defaultExposure(o.cluster, { ...o.context, ruleId: o.ruleId }) },
    recurrence: recurrenceFor(o.cluster),
    stopped_when: { min_exposed: 5, max_recurrences: 0 },
    ...(o.promotes?.baseline !== undefined ? { baseline: o.promotes.baseline } : {}),
    ...(out.instruction !== undefined
      ? { instruction: out.instruction, promotion_attempts: [] }
      : {}),
    state: 'active',
    history: [],
  };
  return {
    id: o.proposalId,
    created: today(),
    status: 'open',
    cluster: {
      detector: o.cluster.detector,
      key: clusterKey(o.cluster.findings[0] ?? ({} as Finding)),
      facts: o.cluster.facts,
    },
    findings: o.cluster.findings.map((f) => f.id),
    rung,
    fits,
    why_not_higher: rule.why_not_higher,
    promotes: o.promotes?.id ?? null,
    ...(o.refresh === true ? { refresh: true } : {}),
    rule,
    ops,
    notes: out.notes,
  };
}

/** The rule a proposal becomes when approved (merged into the rule it promotes, if any). */
export function approvedRule(p: Proposal, existing: RuleT | undefined, by: string): RuleT {
  const date = today();
  // A lint rule is not active until ESLint enables it; `strop apply` checks that.
  const state = p.rule.artifact.eslint_rule !== undefined ? 'unwired' : 'active';
  if (existing === undefined) {
    return Rule.parse({
      ...p.rule,
      approved_by: by,
      state,
      history: [{ date, state, rung: p.rung, note: `approved ${p.id}` }],
    });
  }
  const evidence = [...existing.evidence];
  for (const e of p.rule.evidence)
    if (!evidence.some((x) => x.finding === e.finding)) evidence.push(e);
  // A promoted rule is no longer a soft rule: it keeps no instruction marker.
  const rest: Partial<RuleT> = { ...existing };
  delete rest.instruction;
  const attempts = existing.promotion_attempts;
  delete rest.promotion_attempts;
  return Rule.parse({
    ...rest,
    title: existing.title,
    rung: p.rung,
    soft: p.rung === 5,
    why_not_higher: p.rule.why_not_higher,
    approved_by: by,
    proposal: p.id,
    evidence,
    artifact: p.rule.artifact,
    exposure: existing.exposure,
    recurrence: existing.recurrence,
    promotion_attempts:
      p.refresh === true
        ? (attempts ?? [])
        : [...(attempts ?? []), { date, to_rung: p.rung, outcome: `approved ${p.id}` }],
    state,
    history: [
      ...existing.history,
      {
        date,
        state,
        rung: p.rung,
        note:
          p.refresh === true
            ? `regenerated at rung ${p.rung} (${p.id})`
            : `promoted from rung ${existing.rung} to ${p.rung} (${p.id})`,
      },
    ],
  });
}

/** The ids already taken, for allocating new ones. */
export function takenIds(dataDir: string): string[] {
  return [
    ...readRules(dataDir).map((r) => r.id),
    ...readProposals(dataDir).flatMap((p) => [p.id, p.rule.id]),
  ];
}
