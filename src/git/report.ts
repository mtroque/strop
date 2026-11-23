import type { Links } from './store.js';

function plural(n: number, w: string): string {
  return `${n} ${w}${n === 1 ? '' : 's'}`;
}

/** The git part of `strop scan`'s report: the repo, link methods and merge states. */
export function formatLinks(links: Links, redact: (s: string) => string): string {
  const all = Object.values(links.sessions).flat();
  const count = (vals: string[]) => {
    const m = new Map<string, number>();
    for (const v of vals) m.set(v, (m.get(v) ?? 0) + 1);
    return [...m].map(([k, n]) => `${n} ${k}`).join(', ');
  };
  const out = [
    `git         ${redact(links.repo)} (default branch ${links.defaultBranch}); gh: ${links.gh}`,
  ];
  if (all.length === 0) {
    out.push('  links     no commits linked to any session');
    return out.join('\n');
  }
  out.push(
    `  links     ${plural(all.length, 'commit')}: ${count(all.map((c) => (c.method === 'branch-window' ? 'branch-window (weak)' : c.method)))}`,
    `  merged    ${count(all.map((c) => (c.merged === null ? 'not merged' : c.merged.how)))}`,
  );
  for (const [id, commits] of Object.entries(links.sessions)) {
    if (commits.length === 0) continue;
    const list = commits
      .map(
        (c) =>
          `${c.sha.slice(0, 7)} (${c.method}${c.merged !== null ? `, merged ${c.merged.how}${c.merged.sha !== c.sha ? ` as ${c.merged.sha.slice(0, 7)}` : ''}` : ''})`,
      )
      .join(', ');
    out.push(`  ${id}  ${list}`);
  }
  return out.join('\n');
}
