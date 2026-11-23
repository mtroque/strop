import type { ScanResult } from './index.js';

function plural(n: number, word: string, many = `${word}s`): string {
  return `${n} ${n === 1 ? word : many}`;
}

function truncate(s: string, max: number): string {
  return s.length <= max ? s : s.slice(0, Math.max(0, max - 1)) + '…';
}

/** The coverage report printed by `strop scan`. */
export function formatScan(r: ScanResult): string {
  const out: string[] = [];
  const parsed = r.files.filter((f) => f.status === 'parsed');
  const skipped = r.files.filter((f) => f.status === 'skipped');
  const events = r.sessions.reduce((n, s) => n + s.events.length, 0);
  const byAdapter = new Map<string, number>();
  for (const s of r.sessions) byAdapter.set(s.adapter, (byAdapter.get(s.adapter) ?? 0) + 1);
  const adapters =
    byAdapter.size === 1
      ? [...byAdapter.keys()].join('')
      : [...byAdapter].map(([a, n]) => `${n} ${a}`).join(', ');

  out.push(`sources     ${plural(r.sources.length, 'location')} looked in`);
  for (const s of r.sources) {
    const status = s.exists
      ? plural(s.transcripts, 'transcript') +
        (s.otherFiles > 0 ? `, ${plural(s.otherFiles, 'other file')} ignored` : '')
      : 'not found';
    out.push(`  ${s.exists ? 'ok     ' : 'missing'}   ${s.path}  (${s.origin}): ${status}`);
  }
  out.push(
    `transcripts ${r.files.length} found, ${parsed.length} parsed, ${skipped.length} skipped`,
  );
  for (const f of skipped) out.push(`  skipped   ${f.file}: ${f.reason ?? 'unknown reason'}`);
  for (const f of r.files.filter((x) => x.badLines.length > 0)) {
    const lines = f.badLines.slice(0, 5).join(', ') + (f.badLines.length > 5 ? ', …' : '');
    out.push(`  warning   ${f.file}: ${plural(f.badLines.length, 'unreadable line')} (${lines})`);
  }
  for (const f of r.files.filter((x) => x.status === 'parsed' && x.repeatedSessions)) {
    for (const rep of f.repeatedSessions ?? []) {
      out.push(
        `  warning   ${f.file}: session ${rep.id} already read from ${rep.firstFile}; not included`,
      );
    }
  }
  const ignored = new Map<string, number>();
  for (const f of r.files) {
    for (const [t, n] of Object.entries(f.ignoredTypes)) ignored.set(t, (ignored.get(t) ?? 0) + n);
  }
  if (ignored.size > 0) {
    const list = [...ignored]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([t, n]) => `${t} ${n}`)
      .join(', ');
    out.push(`  records   not turned into events: ${list}`);
  }
  const dups = r.files.reduce((n, f) => n + f.duplicates, 0);
  if (dups > 0) out.push(`  records   ${plural(dups, 'duplicate')} dropped`);

  const versions = new Map<string, number>();
  for (const s of r.sessions) {
    for (const v of s.versions) {
      const k = `${s.adapter} ${v}`;
      versions.set(k, (versions.get(k) ?? 0) + 1);
    }
  }
  if (versions.size > 0) {
    out.push(
      `versions    ${[...versions]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([k, n]) => `${k} (${plural(n, 'session')})`)
        .join(', ')}`,
    );
  }
  for (const [k, n] of [...versions].sort(([a], [b]) => a.localeCompare(b))) {
    const [adapter = '', version = ''] = k.split(' ');
    const expected = r.harnessVersions[adapter];
    if (expected !== undefined && version !== expected) {
      out.push(
        `  warning   ${adapter} ${version} (${plural(n, 'session')}) differs from ${expected}, the version the harness strings were taken from; harness blocks may be missed or misread`,
      );
    }
  }
  out.push(
    `sessions    ${r.sessions.length}${adapters ? ` (${adapters})` : ''}, ${plural(events, 'event')}`,
  );
  if (r.sessions.length === 0 && r.files.length === 0) {
    out.push('  no transcripts found in any location above; pass --path to point at others');
  }
  for (const s of [...r.sessions].sort((a, b) => (a.start ?? '').localeCompare(b.start ?? ''))) {
    const when = s.start?.replace('T', ' ').slice(0, 16) ?? '-';
    const branch = s.branches.at(-1) ?? '-';
    const title = s.title !== undefined ? `  "${truncate(s.title, 50)}"` : '';
    out.push(
      `  ${s.id}  ${String(s.events.length).padStart(4)} events  ${when}  ${branch}${title}`,
    );
  }
  return out.join('\n');
}
