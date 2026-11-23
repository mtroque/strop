// Runs package scripts one after another and prints one line per script, plus the tail of the
// output of the first one that fails. Used by the git hooks so their output is short enough to
// read whole: nobody (human or agent) needs to pipe a commit through `tail` to see the result,
// which would hide its exit status.
//
//   tsx scripts/quiet.ts typecheck lint test
import { spawnSync } from 'node:child_process';

const SHOWN_LINES = 40;

const scripts = process.argv.slice(2);
if (scripts.length === 0) {
  console.error('usage: tsx scripts/quiet.ts <script> [<script> ...]');
  process.exit(2);
}

for (const script of scripts) {
  const started = Date.now();
  const r = spawnSync('pnpm', ['-s', 'run', script], {
    encoding: 'utf8',
    env: { ...process.env, FORCE_COLOR: '0' },
  });
  const secs = ((Date.now() - started) / 1000).toFixed(1);
  if (r.status === 0) {
    console.log(`✓ ${script} (${secs}s)`);
    continue;
  }
  const lines = `${r.stdout}${r.stderr}`.split('\n').filter((l) => l.trim() !== '');
  const shown = lines.slice(-SHOWN_LINES);
  console.log(`✗ ${script} (exit ${r.status ?? r.signal ?? '?'}, ${secs}s)`);
  if (lines.length > shown.length) console.log(`  … ${lines.length - shown.length} earlier lines`);
  for (const l of shown) console.log(`  ${l}`);
  process.exit(r.status ?? 1);
}
