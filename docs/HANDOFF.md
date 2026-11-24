# Handoff: after M5 (accepted), before M6

For the next session. `docs/PLAN.md` stays the source of truth; this is only where things stand.

## State

- **Milestones M0 to M5 are built**, each with `pnpm verify` green and a demo (`pnpm demo:m4`, `pnpm demo:m5`; CI runs both). M5 is accepted after the second review's fixes; M6 is next.
- **The M4 review items are done** (PLAN.md §8, decisions 17 to 21):
  - lint rules stay `unwired` until `eslint --print-config` shows them enabled;
  - the proposal notes describe pairing a lint rule with the rung-4 gate;
  - gates and hooks fail loudly, with a test for each.
- **The first M5 review's fixes are done** (decisions 18 and 22):
  - a baseline below N exposed sessions (or none) is too little data to compare: the report says "baseline below N" and suggests no promotion or retirement (R-0003 in the demo);
  - attempts per exposed session (blocked plus got through) are shown before and since, and judge nothing yet;
  - Strop's own changes (`strop apply`/`propose`/`approve`, copies out of `.strop/proposals/`) are never bypasses;
  - calls labeled `tests:` in a hand-labels file are neither firing nor exposure.
- **The second M5 review's fixes are done** (decisions 23 to 25); M5 is accepted after them:
  - "clearly below" is one exact test, at most half the share of exposed sessions before (2·a·d ≤ b·c on whole counts), with the threshold printed ("needs ≤ 40% of sessions") and fixtures on both sides of it;
  - rule changes record who ran them (`initiated: agent` from `CLAUDECODE`, with the session); weakening a rule needs a human at a terminal typing the rule id (`--yes` alone is refused); the report lists agent-run rule changes under "changed by agent", and a weakening one is a bypass even if the gate was got past; `strop reinstate` undoes a retirement;
  - a copy out of `.strop/proposals/` counts as Strop's own only if it matches an approved proposal's recorded hash;
  - the report and EVAL.md say this repo's numbers are biased (the agent builds the rules it is measured on); launch numbers come from other repos, Tablekeeper first.
- **R-0001 is measured.**
  - Baseline, per exposed session, re-measured in the second M5 review with the M5 detector over the whole M0–M4 session: 1 of 1 exposed sessions with the problem, 75 of 144 exposed calls (79 findings, 4 hand-labeled false positives). The first restatement (M4 detector, first 778 events) was 67 of 128; the 8 extra masked calls are checks piped into `grep`/`sed`, forms R-0001's hook does not block. That is 1 exposed session, below N, so R-0001 can hold but can't yet be judged `recurring`.
  - It landed `2026-11-23T16:24:09Z` (the hook commit).
  - Since then, one session (the one that built M5) with 0 masked calls out of 41 exposed and no bypasses (one `exit-0` finding, failure text from a grep of a log whose status was read, is labeled fp). Its one block was a deliberate test (`pnpm verify | tail -5`, labeled in `fixtures/eval/dogfood.yaml` under `tests:`), so the check fired 0 times. Attempts: 67.0 per exposed session before, 0.0 since. State: `active`, 1 of the 5 exposed sessions it needs.
- **R-0001's hook was regenerated** (`--refresh`, P-0004) to warn on bad input instead of passing silently. What it blocks is unchanged.

## Notes

- **Measurement needs a fresh scan.** `strop scan && strop findings && strop report` updates R-0001 with every new session. Every session in this repo is exposed (they all run checks and commits), so it should reach `holding` after four more clean sessions.
- **Consider extending R-0001's hook** to `| grep`/`| sed` and the other filter forms: the old session used them 8 times, and a session under the hook that does will show as `bypassed`.
- **The detector is broader than the hook on purpose.** `masked-failure` finds `|&`, `bash -c "… | tail"`, other filters and `|| echo`. R-0001's hook blocks only `| tail`/`| head` and `|| true`. If one of the others shows up, `strop report` says `bypassed`.
- **Testing a check by hand:** label the call under `tests:` in `fixtures/eval/dogfood.yaml`, or it counts as the check firing.
- **Email for M7.** Commits through M4 carry the owner's personal email; cover it in the M7 sweep. From M5 on, commits use the GitHub noreply address, set in the global git config (`181335750+mtroque@users.noreply.github.com`; no repo-level override).
- **Don't pipe check or commit output.** Redirect it to a file and read the file. That's R-0001, and the hook enforces it.
- **Private notes.** `~/strop-notes/ORIGIN.md` may be read for reference; never copy from it into the repo.
- **Data that stays local.** `.strop/sessions`, `findings`, `links.json` and `proposals` are gitignored. Only `.strop/rules/` is committed, and it holds pointers only.

## M6 guardrails (from the M5 review)

- The judge sees only redacted events, and the eval checks that.
- Judge results are cached by evidence hash, so reruns don't change.
- A hand-labeled set of repeated corrections, kept out of prompt tuning; report precision, recall, cost and time per session, for both `claude -p` and the API path.
- With the judge off, everything from M0 to M5 behaves exactly as now, with a test for that.
- Stop for review before going far into M6.
