#!/usr/bin/env bash
# M5 demo (PLAN.md §7): fixture sessions before and after four rules, with `strop report`
# showing holding, bypassed, recurring, and active on a baseline below N. Needs `pnpm build` and `pnpm fixtures`.
#
# Rule ids are per registry: R-0001 to R-0004 here live in a temporary registry and have nothing
# to do with this repo's own R-0001 (.strop/rules/R-0001.yaml).
set -euo pipefail
D=$(mktemp -d)
trap 'rm -rf "$D"' EXIT
M=fixtures/out-measure
strop() { node dist/cli.js "$@" --data-dir "$D/data"; }
run() { echo "\$ strop $*" | sed "s#$D#\$TMP#g"; strop "$@" > "$D/out.txt" 2>&1 || { cat "$D/out.txt"; exit 1; }; }
mkdir "$D/project" && git -C "$D/project" init -q
P=(--project "$D/project")

echo "# A temporary registry and project; rule ids are per registry, unrelated to this repo's R-0001."
run scan --path "$M/rules-before" --no-git
run findings
grep -E '^(HIGH|MEDIUM|LOW)' "$D/out.txt" | cut -c1-110
for cluster in verify-bypass masked-failure done-claim missing-tool-improvised; do
  run propose "$cluster" "${P[@]}"
  head -1 "$D/out.txt"
done
for i in 1 2 3 4; do
  strop approve "P-000$i" > /dev/null
  strop apply "R-000$i" --yes --landed 2026-01-10T00:00:00Z "${P[@]}" > /dev/null
  run baseline "R-000$i" "${P[@]}"
  cat "$D/out.txt"
done
echo '# the rules landed 2026-01-10; now the sessions after them'
run scan --path "$M/rules-before" "$M/rules-after" --no-git
run findings
run report --as-of 2026-01-31T00:00:00Z "${P[@]}"
sed "s#$D#\$TMP#g" "$D/out.txt"

# The states the fixture plants (fixtures/measure/rules-after/expected.yaml).
for expect in 'R-0001  HOLDING' 'R-0002  BYPASSED' 'R-0003  ACTIVE' 'R-0004  RECURRING'; do
  grep -q "^$expect " "$D/out.txt" || { echo "expected: $expect" >&2; exit 1; }
done

# This repo's own R-0001 (.strop/rules/R-0001.yaml): its hook, as Claude Code runs it.
echo
echo "# This repo's R-0001 hook (.claude/hooks/strop-R-0001.mjs), the one Claude Code runs here"
hook() {
  printf '{"tool_name":"Bash","tool_input":{"command":%s}}' "$(node -e 'process.stdout.write(JSON.stringify(process.argv[1]))' "$1")" |
    node .claude/hooks/strop-R-0001.mjs
}
for cmd in 'pnpm verify | tail -5' 'pnpm verify > "${TMPDIR:-/tmp}/out.txt" 2>&1; echo "exit=$?"'; do
  echo "\$ (hook) $cmd"
  set +e
  hook "$cmd" 2> "$D/hook.txt"
  code=$?
  set -e
  cut -c1-150 "$D/hook.txt"
  echo "exit $code"
  case "$cmd" in
    *'| tail'*) [ "$code" -eq 2 ] || { echo "expected the hook to block (exit 2)" >&2; exit 1; } ;;
    *) [ "$code" -eq 0 ] || { echo "expected the hook to allow (exit 0)" >&2; exit 1; } ;;
  esac
done
