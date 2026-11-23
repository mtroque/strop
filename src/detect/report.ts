import type { Finding, Severity } from './finding.js';

const RANK: Record<Severity, number> = { high: 0, medium: 1, low: 2 };

export function severityAtLeast(f: Finding, min: Severity): boolean {
  return RANK[f.severity] <= RANK[min];
}

/** "claude-code:dac1c98a-…#6" -> "claude-code:dac1c98a#6" */
export function shortEvent(event: string): string {
  return event.replace(/^([\w-]+:)([0-9a-f]{8})[0-9a-f-]*(#\d+)?$/, '$1$2$3');
}

export function sortFindings(findings: readonly Finding[]): Finding[] {
  const seq = (f: Finding) => Number(f.evidence[0]?.event.split('#').at(-1) ?? 0);
  return [...findings].sort(
    (a, b) =>
      RANK[a.severity] - RANK[b.severity] ||
      a.session.localeCompare(b.session) ||
      seq(a) - seq(b) ||
      a.detector.localeCompare(b.detector),
  );
}

/** The findings table printed by `strop findings`. */
export function formatFindings(findings: readonly Finding[], width = 160): string {
  if (findings.length === 0) return 'no findings';
  const rows = sortFindings(findings).map((f) => ({
    sev: f.severity.toUpperCase(),
    det: f.detector,
    at: shortEvent(f.evidence[0]?.event ?? f.session),
    summary: f.summary,
  }));
  const w = {
    sev: Math.max(...rows.map((r) => r.sev.length)),
    det: Math.max(...rows.map((r) => r.det.length)),
    at: Math.max(...rows.map((r) => r.at.length)),
  };
  return rows
    .map((r) => {
      const line = `${r.sev.padEnd(w.sev)}  ${r.det.padEnd(w.det)}  ${r.at.padEnd(w.at)}  ${r.summary}`;
      return line.length > width ? line.slice(0, width - 1) + '…' : line;
    })
    .join('\n');
}

export function formatCounts(findings: readonly Finding[]): string {
  const by = new Map<string, number>();
  for (const f of findings) by.set(f.detector, (by.get(f.detector) ?? 0) + 1);
  const sev = (s: Severity) => findings.filter((f) => f.severity === s).length;
  const det = [...by]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([d, n]) => `${d} ${n}`)
    .join(', ');
  return `${findings.length} finding${findings.length === 1 ? '' : 's'} (${sev('high')} high, ${sev('medium')} medium, ${sev('low')} low)${det ? `: ${det}` : ''}`;
}
