# Handoff: after M5, before M6

For the next session. `docs/PLAN.md` stays the source of truth; this is only where things stand.

## State

- **Milestones M0 to M5 are built**, each with `pnpm verify` green and a demo (`pnpm demo:m4`, `pnpm demo:m5`; CI runs both). M5 waits for review.
- **The M4 review items are done** (PLAN.md §8, decisions 17 to 21):
  - lint rules stay `unwired` until `eslint --print-config` shows them enabled;
  - the proposal notes describe pairing a lint rule with the rung-4 gate;
  - gates and hooks fail loudly, with a test for each.
- **The first M5 review's fixes are done** (decisions 18 and 22):
  - a baseline below N exposed sessions (or none) is too little data to compare: the report says "baseline below N" and suggests no promotion or retirement (R-0003 in the demo);
  - attempts per exposed session (blocked plus got through) are shown before and since, and judge nothing yet;
  - Strop's own changes (`strop apply`/`propose`/`approve`, copies out of `.strop/proposals/`) are never bypasses;
  - calls labeled `tests:` in a hand-labels file are neither firing nor exposure.
- **R-0001 is measured.**
  - Baseline, per exposed session: 1 of 1 exposed sessions with the problem, and 67 of 128 exposed calls (71 findings, 4 hand-labeled false positives removed). That is 1 exposed session, below N, so R-0001 can hold but can't yet be judged `recurring`.
  - It landed `2026-11-23T16:24:09Z` (the hook commit).
  - Since then, one session (the one that built M5) with 0 masked calls out of 24 exposed and no bypasses. Its one block was a deliberate test (`pnpm verify | tail -5`, labeled in `fixtures/eval/dogfood.yaml` under `tests:`), so the check fired 0 times. Attempts: 67.0 per exposed session before, 0.0 since. State: `active`, 1 of the 5 exposed sessions it needs.
- **R-0001's hook was regenerated** (`--refresh`, P-0004) to warn on bad input instead of passing silently. What it blocks is unchanged.

## Notes

- **Measurement needs a fresh scan.** `strop scan && strop findings && strop report` updates R-0001 with every new session. Every session in this repo is exposed (they all run checks and commits), so it should reach `holding` after four more clean sessions.
- **The detector is broader than the hook on purpose.** `masked-failure` finds `|&`, `bash -c "… | tail"`, other filters and `|| echo`. R-0001's hook blocks only `| tail`/`| head` and `|| true`. If one of the others shows up, `strop report` says `bypassed`.
- **Testing a check by hand:** label the call under `tests:` in `fixtures/eval/dogfood.yaml`, or it counts as the check firing.
- **Email for M7.** Commits through M4 carry the owner's personal email; cover it in the M7 sweep. From M5 on, commits use the GitHub noreply address, set in the global git config (`181335750+mtroque@users.noreply.github.com`; no repo-level override).
- **Don't pipe check or commit output.** Redirect it to a file and read the file. That's R-0001, and the hook enforces it.
- **Private notes.** `~/strop-notes/ORIGIN.md` may be read for reference; never copy from it into the repo.
- **Data that stays local.** `.strop/sessions`, `findings`, `links.json` and `proposals` are gitignored. Only `.strop/rules/` is committed, and it holds pointers only.
