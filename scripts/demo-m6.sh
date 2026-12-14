#!/usr/bin/env bash
# M6 demo (PLAN.md §7): the three-session repeated-correction fixture produces one cluster;
# with --judge, it is tagged with valid citations and cached by evidence hash.
# Needs `pnpm build` and `pnpm fixtures`.
set -euo pipefail
D=$(mktemp -d)
trap 'rm -rf "$D"' EXIT
strop() { node dist/cli.js "$@" --data-dir "$D/data"; }

echo "# 1. Scan the 3-session repeated-correction fixture"
strop scan --path fixtures/out/repeated-correction --no-git

echo
echo "# 2. Without --judge: deterministic clustering lists the candidate cluster for a human"
strop findings > "$D/no-judge.txt"
cat "$D/no-judge.txt"
grep -q 'repeated-correction candidates (1 cluster' "$D/no-judge.txt" || {
  echo "expected 1 repeated-correction cluster" >&2
  exit 1
}

echo
echo "# 3. With --judge: confirmed and tagged with valid citations (using a local stub for claude -p)"
mkdir -p "$D/bin"
cat > "$D/bin/claude" << 'EOF'
#!/usr/bin/env node
import { readFileSync } from 'node:fs';
const prompt = readFileSync(0, 'utf8');
const turns = [...prompt.matchAll(/turn\s+(\S+#\d+)\s+\(user\):\s+(.+)/g)];
const citations = turns.map((m) => ({ event: m[1], quote: m[2].slice(0, 28).trim() }));
const verdict = {
  isCorrection: true,
  tag: 'named-exports-only',
  summary: 'User repeatedly asked for named exports instead of default exports.',
  citations,
};
process.stdout.write(JSON.stringify({
  result: JSON.stringify(verdict),
  total_cost_usd: 0.0004,
  duration_ms: 12,
  usage: { input_tokens: 140, output_tokens: 55 },
}));
EOF
chmod +x "$D/bin/claude"

PATH="$D/bin:$PATH" strop findings --judge > "$D/with-judge.txt"
cat "$D/with-judge.txt"
grep -q 'MEDIUM  repeated-correction' "$D/with-judge.txt" || {
  echo "expected confirmed repeated-correction finding" >&2
  exit 1
}
grep -q 'named-exports-only' "$D/with-judge.txt" || {
  echo "expected tag named-exports-only" >&2
  exit 1
}
grep -q 'redacted chars sent' "$D/with-judge.txt" || {
  echo "expected redacted char count in judge summary" >&2
  exit 1
}

echo
echo "# 4. Re-running --judge hits the evidence-hash cache (0 calls, 1 cached)"
PATH="$D/bin:$PATH" strop findings --judge > "$D/cached.txt"
grep -q '0 calls, 1 cached' "$D/cached.txt" || {
  cat "$D/cached.txt"
  echo "expected cache hit on second run" >&2
  exit 1
}
tail -1 "$D/cached.txt"
