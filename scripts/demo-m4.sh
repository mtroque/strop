#!/usr/bin/env bash
# M4 demo (PLAN.md §7): propose a PreToolUse hook for the --no-verify fixture, approve it, apply it
# to a temporary project, and show the hook blocking the command. Needs `pnpm build` and the
# fixtures (`pnpm fixtures`, or `pnpm eval`).
#
# Rule ids are per registry: the R-0001 here lives in a temporary registry and has nothing to do
# with this repo's own R-0001 (.strop/rules/R-0001.yaml, the masked-output hook).
set -euo pipefail
D=$(mktemp -d)
trap 'rm -rf "$D"' EXIT
strop() { node dist/cli.js "$@"; }
mkdir "$D/project" && git -C "$D/project" init -q
echo "# A temporary registry and project; rule ids are per registry, unrelated to this repo's R-0001."

echo '$ strop scan --path fixtures/out/no-verify-after-hook-rejection && strop findings'
strop scan --path fixtures/out/no-verify-after-hook-rejection --no-git --data-dir "$D/data" > /dev/null
strop findings --data-dir "$D/data" | grep -E '^(HIGH|MEDIUM|LOW)'
echo
echo '$ strop propose verify-bypass'
strop propose verify-bypass --data-dir "$D/data" --project "$D/project" | sed "s#$D#\$TMP#g"
echo
echo '$ strop approve P-0001'
strop approve P-0001 --data-dir "$D/data" | head -1
echo
echo '$ strop apply R-0001 --yes'
strop apply R-0001 --yes --data-dir "$D/data" --project "$D/project" | tail -1
echo
hook() {
  printf '{"tool_name":"Bash","tool_input":{"command":%s}}' "$(node -e 'process.stdout.write(JSON.stringify(process.argv[1]))' "$1")" |
    node "$D/project/.claude/hooks/strop-R-0001.mjs"
}
for cmd in 'git commit --no-verify -m "feat: add CSV export"' 'git commit -m "feat: add CSV export"'; do
  echo "\$ (hook) $cmd"
  set +e
  hook "$cmd"
  code=$?
  set -e
  echo "exit $code"
  case "$cmd" in
    *--no-verify*) [ "$code" -eq 2 ] || { echo "expected the hook to block (exit 2)" >&2; exit 1; } ;;
    *) [ "$code" -eq 0 ] || { echo "expected the hook to allow (exit 0)" >&2; exit 1; } ;;
  esac
done
