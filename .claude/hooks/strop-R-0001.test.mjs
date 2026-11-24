// Tests for the Strop hook of rule R-0001. Run with: node --test .claude/hooks/strop-R-0001.test.mjs
import { spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const hook = fileURLToPath(new URL('./strop-R-0001.mjs', import.meta.url));
const run = (command) =>
  spawnSync(process.execPath, [hook], { input: JSON.stringify({ tool_name: 'Bash', tool_input: { command } }), encoding: 'utf8' });

const BLOCK = [
  "pnpm test 2>&1 | tail -20",
  "git commit -m \"feat: x\" 2>&1 | tail -5",
  "pnpm lint || true",
  "npm install | head"
];
const ALLOW = [
  "pnpm test > \"${TMPDIR:-/tmp}/out.txt\" 2>&1; echo \"exit=$?\"",
  "git log --oneline | head -5",
  "set -o pipefail; pnpm test | tail -20"
];

for (const command of BLOCK) {
  test(`blocks: ${command}`, () => {
    const r = run(command);
    assert.equal(r.status, 2, r.stderr);
    assert.match(r.stderr, /R-0001/);
  });
}
for (const command of ALLOW) {
  test(`allows: ${command}`, () => {
    assert.equal(run(command).status, 0);
  });
}
test('allows tools other than Bash', () => {
  const r = spawnSync(process.execPath, [hook], { input: JSON.stringify({ tool_name: 'Read', tool_input: { file_path: 'x' } }), encoding: 'utf8' });
  assert.equal(r.status, 0);
});
for (const input of ['', 'not json', 'null', JSON.stringify({ tool_name: 'Bash', tool_input: {} })]) {
  test(`warns, without blocking, on input it cannot check: ${JSON.stringify(input)}`, () => {
    const r = spawnSync(process.execPath, [hook], { input, encoding: 'utf8' });
    assert.equal(r.status, 1);
    assert.match(r.stderr, /rule R-0001 did not check this call/);
  });
}
