/**
 * Deterministic repeated-correction candidate extraction and clustering (PLAN.md §2, Detection).
 * Runs with or without an LLM judge: without a judge, clusters and candidates are listed for a
 * human to tag; with a judge, each cluster is sent (redacted) for confirmation and tagging.
 */
import type { Event, Session } from '../adapters/types.js';
import { eventText, sha256, short } from '../detect/make.js';

export interface CorrectionCandidate {
  session: string;
  seq: number;
  /** "<session>#<seq>" */
  event: string;
  source: { file: string; line: number };
  /** Redacted user text. */
  text: string;
  /** Preceding assistant/tool event that the user appears to be correcting. */
  context?: {
    event: string;
    actor: Event['actor'];
    excerpt: string;
  };
  markers: string[];
  tokens: string[];
  sha256: string;
}

export interface CorrectionCluster {
  id: string;
  candidates: CorrectionCandidate[];
  /** Unique session ids represented in this cluster, sorted. */
  sessions: string[];
  /** Content tokens shared across at least two candidates in the cluster. */
  sharedTokens: string[];
  /** Deterministic SHA-256 of the canonical redacted cluster payload (for judge caching). */
  evidenceHash: string;
}

const CORRECTION_MARKERS: readonly { name: string; re: RegExp }[] = [
  { name: 'no', re: /^\s*no[\s,!.:;-]/i },
  { name: "don't", re: /\b(?:don't|do not|dont)\b/i },
  { name: 'instead', re: /\binstead\b/i },
  { name: 'I said', re: /\bi\s+(?:already\s+)?(?:said|told|asked)\b/i },
  { name: 'wrong', re: /\bwrong\b/i },
  {
    name: 'stop',
    re: /\bstop\s+(?:doing|using|adding|writing|modifying|changing|running|editing|putting|creating)\b|^\s*stop[\s,!.:-]/i,
  },
  { name: 'why did you', re: /\bwhy\s+did\s+you\b/i },
  {
    name: 'never',
    re: /\bnever\s+(?:use|do|add|put|run|commit|push|skip|modify|edit|write|delete|create)\b/i,
  },
  { name: 'not like that', re: /\bnot\s+like\s+that\b/i },
  { name: 'actually', re: /^\s*actually[\s,]+(?:no|don't|do not|use|keep|stop|never)\b/i },
];

/** Common words and correction boilerplate excluded when measuring topical overlap. */
const STOPWORDS = new Set([
  'a',
  'an',
  'the',
  'and',
  'or',
  'but',
  'if',
  'in',
  'on',
  'at',
  'to',
  'for',
  'of',
  'with',
  'by',
  'from',
  'as',
  'is',
  'are',
  'was',
  'were',
  'be',
  'been',
  'being',
  'it',
  'its',
  'this',
  'that',
  'these',
  'those',
  'i',
  'you',
  'we',
  'they',
  'me',
  'my',
  'your',
  'our',
  'please',
  'just',
  'so',
  'no',
  'not',
  'dont',
  'do',
  'did',
  'does',
  'instead',
  'wrong',
  'stop',
  'why',
  'said',
  'told',
  'asked',
  'already',
  'never',
  'actually',
  'like',
  'can',
  'could',
  'should',
  'would',
  'will',
  'have',
  'has',
  'had',
  'make',
  'sure',
  'always',
  'use',
  'using',
  'used',
  'keep',
  'put',
  'get',
  'here',
  'there',
  'when',
  'what',
  'how',
  'all',
  'any',
  'some',
  'more',
  'only',
  'again',
  'still',
  'time',
  'times',
  'thing',
  'things',
  'way',
  'want',
  'need',
  'neednt',
  'must',
]);

/** Normalizes text into content tokens for cross-session clustering. */
export function tokenizeForCluster(text: string): string[] {
  const raw = text
    .toLowerCase()
    .replaceAll("'", '')
    .split(/[^a-z0-9_-]+/)
    .filter((t) => t.length >= 3 && !STOPWORDS.has(t));
  const stemmed = raw.map((t) => {
    if (t.length > 5 && t.endsWith('ing')) return t.slice(0, -3);
    if (t.length > 5 && t.endsWith('ed')) return t.slice(0, -2);
    if (t.length > 5 && t.endsWith('es')) return t.slice(0, -2);
    if (t.length > 3 && t.endsWith('s') && !t.endsWith('ss')) return t.slice(0, -1);
    return t;
  });
  return [...new Set(stemmed)].sort();
}

export function matchCorrectionMarkers(text: string): string[] {
  const trimmed = text.trim();
  if (trimmed === '') return [];
  const matched: string[] = [];
  for (const m of CORRECTION_MARKERS) {
    if (m.re.test(trimmed)) matched.push(m.name);
  }
  return matched;
}

/**
 * Extracts user turns that follow assistant work and contain correction markers.
 * All text comes from the already-redacted Session events.
 */
export function extractCorrectionCandidates(sessions: readonly Session[]): CorrectionCandidate[] {
  const out: CorrectionCandidate[] = [];
  for (const session of sessions) {
    let sawAssistantWork = false;
    let lastWork: Event | undefined;
    for (const e of session.events) {
      if (e.sidechain === true) continue;
      if (e.actor === 'assistant' || e.actor === 'tool') {
        sawAssistantWork = true;
        if (e.kind === 'text' || e.kind === 'tool_call') lastWork = e;
        continue;
      }
      if (e.actor !== 'user' || e.kind !== 'text') continue;
      if (!sawAssistantWork) continue;
      const text = (e.output ?? '').trim();
      const markers = matchCorrectionMarkers(text);
      if (markers.length === 0) continue;
      const tokens = tokenizeForCluster(text);
      if (tokens.length === 0) continue;
      const cand: CorrectionCandidate = {
        session: session.id,
        seq: e.seq,
        event: `${session.id}#${e.seq}`,
        source: e.source,
        text,
        markers,
        tokens,
        sha256: sha256(text),
      };
      if (lastWork !== undefined) {
        cand.context = {
          event: `${lastWork.session}#${lastWork.seq}`,
          actor: lastWork.actor,
          excerpt: short(eventText(lastWork), 160),
        };
      }
      out.push(cand);
    }
  }
  return out;
}

/** Overlap similarity between two token sets: |A ∩ B| / min(|A|, |B|). */
export function tokenOverlap(a: readonly string[], b: readonly string[]): number {
  if (a.length === 0 || b.length === 0) return 0;
  const setB = new Set(b);
  let shared = 0;
  for (const t of a) if (setB.has(t)) shared += 1;
  return shared / Math.min(a.length, b.length);
}

export interface ClusterOptions {
  /** Minimum distinct sessions required to form a repeated-correction cluster (default 2). */
  minSessions?: number;
  /** Minimum token overlap coefficient to link two candidates (default 0.34). */
  minSimilarity?: number;
  /** Minimum shared content tokens required to link two candidates (default 2). */
  minSharedTokens?: number;
}

/**
 * Clusters correction candidates across sessions by token overlap using single-linkage
 * connected components. Returns multi-session clusters and remaining unclustered singles.
 */
export function clusterCorrections(
  candidates: readonly CorrectionCandidate[],
  opts: ClusterOptions = {},
): { clusters: CorrectionCluster[]; singles: CorrectionCandidate[] } {
  const minSessions = opts.minSessions ?? 2;
  const minSimilarity = opts.minSimilarity ?? 0.34;
  const minSharedTokens = opts.minSharedTokens ?? 2;

  const n = candidates.length;
  const parent = Array.from({ length: n }, (_, i) => i);
  const find = (i: number): number => {
    let cur = i;
    while (parent[cur] !== cur) {
      const p = parent[cur] ?? cur;
      parent[cur] = parent[p] ?? p;
      cur = p;
    }
    return cur;
  };
  const union = (a: number, b: number): void => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent[ra] = rb;
  };

  for (let i = 0; i < n; i++) {
    const ci = candidates[i];
    if (ci === undefined) continue;
    const setI = new Set(ci.tokens);
    for (let j = i + 1; j < n; j++) {
      const cj = candidates[j];
      if (cj === undefined) continue;
      let shared = 0;
      for (const t of cj.tokens) if (setI.has(t)) shared += 1;
      const minLen = Math.min(ci.tokens.length, cj.tokens.length);
      const requiredShared = minLen === 1 ? 1 : minSharedTokens;
      if (shared >= requiredShared && tokenOverlap(ci.tokens, cj.tokens) >= minSimilarity) {
        union(i, j);
      }
    }
  }

  const groups = new Map<number, CorrectionCandidate[]>();
  for (let i = 0; i < n; i++) {
    const c = candidates[i];
    if (c === undefined) continue;
    const root = find(i);
    const list = groups.get(root) ?? [];
    list.push(c);
    groups.set(root, list);
  }

  const clusters: CorrectionCluster[] = [];
  const singles: CorrectionCandidate[] = [];

  for (const list of groups.values()) {
    const sorted = [...list].sort((a, b) => a.event.localeCompare(b.event));
    const sessions = [...new Set(sorted.map((c) => c.session))].sort();
    if (sessions.length < minSessions) {
      singles.push(...sorted);
      continue;
    }
    const counts = new Map<string, number>();
    for (const c of sorted) {
      for (const t of c.tokens) counts.set(t, (counts.get(t) ?? 0) + 1);
    }
    const sharedTokens = [...counts.entries()]
      .filter(([, count]) => count >= 2)
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .map(([t]) => t);
    const canonical = sorted
      .map((c) => `${c.event}\t${c.sha256}\t${c.context?.event ?? ''}`)
      .join('\n');
    const evidenceHash = sha256(canonical);
    clusters.push({
      id: `cc_${evidenceHash.slice(0, 8)}`,
      candidates: sorted,
      sessions,
      sharedTokens,
      evidenceHash,
    });
  }

  clusters.sort((a, b) => b.sessions.length - a.sessions.length || a.id.localeCompare(b.id));
  singles.sort((a, b) => a.event.localeCompare(b.event));
  return { clusters, singles };
}

/** Formats unjudged correction clusters for a human to review and tag (PLAN.md §2). */
export function formatCorrectionCandidates(
  clusters: readonly CorrectionCluster[],
  singles: readonly CorrectionCandidate[] = [],
): string {
  if (clusters.length === 0 && singles.length === 0) return '';
  const lines: string[] = [];
  if (clusters.length > 0) {
    lines.push(
      `repeated-correction candidates (${clusters.length} cluster${clusters.length === 1 ? '' : 's'}; run with --judge to confirm and tag):`,
    );
    for (const c of clusters) {
      const terms = c.sharedTokens.slice(0, 5).join(', ');
      lines.push(
        `  ${c.id}  ${c.sessions.length} sessions, ${c.candidates.length} turns${terms ? `  [${terms}]` : ''}`,
      );
      for (const cand of c.candidates) {
        lines.push(`    ${cand.event}  "${short(cand.text, 90)}"`);
      }
    }
  }
  if (singles.length > 0 && clusters.length === 0) {
    lines.push(
      `correction candidates: ${singles.length} single-session turn${singles.length === 1 ? '' : 's'} (no cross-session cluster yet)`,
    );
  }
  return lines.join('\n');
}
