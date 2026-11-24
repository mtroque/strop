# Handoff: after M4, before M5

For the next session. `docs/PLAN.md` stays the source of truth; this is only where things stand.

## State

- **Milestones M0 to M4 are done**, each with `pnpm verify` green, CI green, and a demo rerun from a clean clone. Last commit before this note: `f6c6d52`.
- **M4 review is approved**, with changes still to make (open items 1 to 3 below).
- **This repo has a live rule.** `R-0001` ("Read check and commit output whole; never pipe it") is a `PreToolUse` hook (`.claude/hooks/strop-R-0001.mjs`, registered in `.claude/settings.json`). It was promoted from a CLAUDE.md soft rule through Strop's own flow: adopt, baseline, propose `--promote`, approve, apply. It was regenerated twice (`--refresh`) to fix the suggested redirect and the template copy. Claude Code loads hooks at session start, so the session that built M0 to M4 was never under it; the next session is the first.
- **Pre-commit** runs typecheck, lint, tests and `strop check --staged --fail-on high` (about 0.4s). `pnpm verify` also runs the hook's generated tests (`test:hooks`).

## R-0001 baseline

One session (the one that built M0 to M4), measured on the scan of its first 778 events, just before the hook landed:

| | Count |
|---|--:|
| Check, commit or install calls (exposure) | 128 |
| `masked-failure` findings | 71 |
| Hand-labeled false positives among them (displayed data, `docs/EVAL.md`) | 4 |
| Masked calls after removing those | 67 (52% of 128) |
| Masked at all in the session | yes |

The baseline in `.strop/rules/R-0001.yaml` still holds the M4 form (71 recurrences, rate 71 per exposed session). M5 restates it in the per-session form below and keeps these raw counts.

## Open items for M5

From the M4 review:

1. **Rung-3 apply checks the wiring.** Before a lint rule is marked active, run `eslint --print-config` on a matching file and confirm the rule is enabled. If it isn't, leave the rule in a not-yet-active state with the snippet, and show that state in `strop rules`.
2. **Proposal notes.** Say that the rung-4 `suppression-added` gate flags a newly added `eslint-disable` without a reason, so pairing it with the lint rule closes the file-wide `eslint-disable` gap.
3. **Fail loudly.**
   - A gate whose `strop` isn't installed must fail with a clear message, never pass.
   - A hook that crashes or gets malformed input must print a visible warning instead of staying silent.
   - Add a test for each.

M5 itself (PLAN.md §7), with the review's changes:

4. **Measure per exposed session.** Record masked check commands out of all check commands run, plus whether it happened at all; don't count each masked command as one recurrence. Restate R-0001's baseline that way, without the 4 false positives (67, not 71), keeping the raw counts.
5. **Too little data.** Pick a minimum number of exposed sessions N, put it in PLAN.md, and show it in `strop report`. Below N, a rule moves to neither `holding` nor `recurring`.
6. **Bypasses.** A masked command that gets past the hook in a later session (a pipe written another way, `; true`, …) counts as `bypassed`, not `recurring`. Add fixtures for at least two such cases.
7. **Demo.**
   - Show this repo's real R-0001 hook in a fresh session: `pnpm verify | tail -5` blocked, the redirect-to-file form allowed.
   - In `scripts/demo-m4.sh`, give the `--no-verify` rule an id that can't be confused with this repo's R-0001, or say that ids are per registry, and fix the README demo to match.
8. **The rest of M5:** exposure, recurrence, the rule states, promotion and retirement flags, `strop report`, and the demo with `holding`, `recurring` and `bypassed`.

## Notes

- **Email for M7.** The owner's git author email is in every commit's metadata so far; cover it in the M7 sweep. New commits use a GitHub noreply address.
- **Don't pipe check or commit output.** Redirect it to a file and read the file; that's R-0001, and the hook will now enforce it.
- **Private notes.** `~/strop-notes/ORIGIN.md` may be read for reference; never copy from it into the repo.
- **Data that stays local.** `.strop/sessions`, `findings`, `links.json` and `proposals` are gitignored. Only `.strop/rules/` is committed, and it holds pointers only.
