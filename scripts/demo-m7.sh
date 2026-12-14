#!/usr/bin/env bash
# M7 demo (PLAN.md §7): install the Claude Code plugin locally, simulate a short session ending,
# and see its findings. Needs `pnpm build` and `pnpm fixtures`.
set -euo pipefail
D=$(mktemp -d)
trap 'rm -rf "$D"' EXIT
mkdir -p "$D/project"
STROP_BIN="node $(pwd)/dist/cli.js"

echo "# 1. Install the /strop command and optional SessionEnd hook into a temp project"
$STROP_BIN plugin install --project "$D/project" --with-session-end
$STROP_BIN plugin status --project "$D/project"

echo
echo "# 2. Simulate Claude Code firing SessionEnd on a short session transcript"
TRANSCRIPT=$(find fixtures/out/no-verify-after-hook-rejection -name '*.jsonl' | head -1)
PAYLOAD=$(node -e 'process.stdout.write(JSON.stringify({ session_id: "demo", transcript_path: process.argv[1], cwd: process.argv[2] }))' "$(pwd)/$TRANSCRIPT" "$D/project")
echo "$PAYLOAD" | STROP="$STROP_BIN" node "$D/project/.claude/hooks/strop-session-end.mjs"

echo
echo "# 3. Run strop findings on the project (what /strop runs)"
$STROP_BIN findings --project "$D/project" > "$D/findings.txt"
cat "$D/findings.txt"
grep -q 'HIGH  verify-bypass' "$D/findings.txt" || {
  echo "expected verify-bypass finding after SessionEnd hook" >&2
  exit 1
}
