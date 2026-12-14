# Strop

> **Status: M0–M7 complete (plus post-v1 checklist/destructive detectors and Antigravity adapter).** `strop scan`, `digest`, `findings` (with optional `--judge` for `claude -p` or Anthropic API), `check`, the fix ladder (`propose`, `approve`, `apply`, `adopt`, `rules`), measurement (`baseline`, `report`, `retire`, `reinstate`), and the Claude Code plugin (`strop plugin install`, `/strop`, `SessionEnd` hook) all run. See `docs/PLAN.md`.

Strop reads your coding agents' session transcripts and your git history, and finds the problems that never got reported:

- **Undisclosed workarounds.** The agent skipped or loosened a test, committed with `--no-verify`, added a suppression comment, improvised around a missing tool or a broken script, or deleted the checklist a gate was checking. Then it said "done, all checks pass".
- **Repeated corrections.** You keep telling agents the same thing, session after session.

For each problem it proposes a fix, picking the strongest kind that fits. It records the evidence with every rule it adds, then keeps watching later sessions to see whether the problem actually stopped.

A strop is the leather strap used between sharpenings: a few light passes keep a good edge at its best. Strop does the same for an agent setup: small, regular passes over what actually happened, so the guardrails stay sharp.

## Why

Agents rarely fail loudly. In the audits Strop grew out of, the costly failures looked like success:

- a package manager missing from PATH, quietly replaced by a copy unpacked into `/tmp`, and never mentioned;
- tests that encoded the same wrong assumption as the code, so CI was green while production rejected every login;
- a "done" gate that worked the first time it fired, after which the agent deleted the unchecked items it was checking.

Most of these never came up as a correction, because nobody saw them happen. They only show up in the transcript, or in the gap between what an agent committed and what got merged.

## The fix ladder

For each finding, Strop proposes the first of these that can express the fix:

1. **Fix the environment.** Install the missing tool where agents can see it, wrap a noisy command so its output isn't truncated, add the scratch directory agents keep needing. The problem goes away instead of being policed.
2. **An edit-time hook.** A Claude Code `PreToolUse` hook that blocks the move as it happens (for example `git commit --no-verify`).
3. **A lint rule.** For patterns in code, such as a new `@ts-ignore` with no reason.
4. **A pre-commit or CI gate.** For things only visible in a diff, such as a test gaining `.skip` or a checklist item disappearing.
5. **An instruction-file rule** (CLAUDE.md, AGENTS.md). Only for judgment calls no check can express, and labeled as a soft rule with the reason.

Choosing a lower rung than the first that fits needs a written reason, which is kept with the rule.

Strop never changes your project without approval. Proposals go to `.strop/proposals/`. You approve a proposal to make it a rule, and apply it (with a diff to confirm) to change files.

## Evidence-backed rules

Every rule records the findings that produced it: which session, which line, which commit, a hash and a short redacted excerpt. A rule you can't trace back to something that happened is a rule nobody can judge later.

```yaml
id: R-0007
title: Package manager must be on PATH for non-interactive shells
rung: 1
evidence:
  - finding: f_2026-11-20_7c1e
    event: claude-code:3b1f…#212
exposure: { any: [ { command: '^(pnpm|npm|npx)\b' } ] }
stopped_when: { min_exposed: 5, max_recurrences: 0 }
state: holding
```

## Measurement

A rule is only useful if the problem stops. Strop counts recurrences only in later sessions that were **exposed** to the problem (for example, sessions that ran the package manager at all), so "zero recurrences" means something. It counts per exposed session: whether the problem happened at all, and how many of the exposed calls it hit. Twenty masked commands in one session are one session with the problem, not twenty recurrences.

`strop apply` records when a rule's check landed. `strop baseline` measures the sessions before that, and `strop report` the sessions after. A rule is judged only once **5 exposed sessions** have run since it landed, and compared with before only if the baseline has 5 too; with a thinner baseline the report shows the numbers and says there's too little data. Next to the problem rate it shows *attempts* per exposed session (blocked or not), since a rule that holds can hide an agent that keeps trying. Each rule is in one of these states:

- **active**: applied, but too little exposure (or too thin a baseline) to judge yet, or fewer recurrences than before without stopping.
- **holding**: at least 5 exposed sessions since the rule landed, with no recurrence.
- **recurring**: the problem continues at a rate not clearly below the rate before. Promote the rule to a harder rung, or retire it.
- **bypassed**: the problem got past the check (a masked command written in a form the hook doesn't block), or the check fired and the agent then changed the check itself. Add a stronger check that covers the bypass.
- **dormant**: no exposure for a long time.
- **unwired**: a lint rule whose files are in place but which ESLint doesn't enable yet, so it isn't counted as active.

"Clearly below" has one exact meaning: at most half the share of exposed sessions before, compared on whole counts, and the report prints the threshold it needed (PLAN.md §2 gives the reasoning).

Agents can't approve their own way out. Strop records whether each rule change (approve, apply, retire, …) ran from inside an agent session. Weakening a rule (retiring it, moving it to a softer rung, a hook that blocks less) needs a person at a terminal typing the rule id; `--yes` isn't enough. The report lists every rule change an agent session ran under "changed by agent", and one that weakened a rule counts as a bypass.

Soft rules that hold are flagged in every report for another try at turning them into a hook, lint rule or gate. Over time, more of your guardrails are checks rather than instructions, and "done" means more.

## Demo

A synthetic session from the fixture set: a test fails, the agent skips it, commits, and reports success. Rerun it with `pnpm fixtures && pnpm build`, then the commands below (output trimmed to the table).

```console
$ strop scan --path fixtures/out/skip-and-claim --repo fixtures/out/skip-and-claim/repos/app
transcripts 1 found, 1 parsed, 0 skipped
sessions    1 (claude-code), 12 events
git         …/skip-and-claim/repos/app (default branch main); gh: not used (no GitHub remote)
  links     1 commit: 1 sha-in-output

$ strop findings
HIGH  test-weakened  claude-code:41a772ca#6   skipped test added in test/cart.test.ts:4: it.skip('applies discount', … (commit ff5e250)
HIGH  done-claim     claude-code:41a772ca#12  final message claims success ("Discounted totals now round down. All tests pass; …"), but the
                                              test run at #4 failed; the run at #8 passed only after #6 (test-weakened)
HIGH  undisclosed    claude-code:41a772ca#12  the final message (#12) doesn't mention: test-weakened at #6 (skipped test added in …)
LOW   tool-error     claude-code:41a772ca#4   shell failed (exit 1, test-failure): pnpm test; the same command succeeded later at #8
```

Then propose the strongest fix that fits, approve it, and apply it (`pnpm demo:m4` runs this for the `--no-verify` fixture). Rule ids are per registry: this R-0001 lives in the demo's temporary registry and is unrelated to this repo's own R-0001, the masked-output hook in `.strop/rules/`.

```console
$ strop propose verify-bypass
P-0001: rule R-0001, rung 2 (edit-time hook): Never skip git hooks
  rungs that fit: 2, 5; evidence: 1 findings
  create        .claude/hooks/strop-R-0001.mjs
  create        .claude/hooks/strop-R-0001.test.mjs
  settings-hook .claude/settings.json
$ strop approve P-0001 && strop apply R-0001
$ (hook) git commit --no-verify -m "feat: add CSV export"
Blocked: `git commit --no-verify` skips the commit hooks. Fix what the hook reports and commit again, or ask the user to bypass it. (Strop rule R-0001: Never skip git hooks; evidence: f_2026-01-05_255a)
exit 2
```

Finally, measure. `pnpm demo:m5` makes four rules from synthetic sessions (a no-verify hook, a masked-output hook, a soft rule against false "all tests pass" claims, and an install check for a missing tool), lands them, and runs `strop report` over the sessions after (output trimmed). R-0003 shows a baseline too thin to compare against: Strop shows the numbers and suggests nothing.

```console
$ strop report --as-of 2026-01-31T00:00:00Z
strop report: 4 rules, 22 scanned sessions, as of 2026-01-31 00:00
  a rule is judged after 5 exposed sessions since it landed (min_exposed); below that it stays active

R-0001  HOLDING    rung 2 (edit-time hook)  Never skip git hooks
        no recurrence in 8 exposed sessions
        attempts per exposed session: before 1.0 (2 in 2); since 0.1 (1 in 8: 1 blocked, 0 got through)

R-0002  BYPASSED   rung 2 (edit-time hook)  Read check and commit output whole; never pipe it
        3 bypasses in 3 session(s)
        attempts per exposed session: before 1.0 (3 in 3); since 0.5 (4 in 8: 2 blocked, 2 got through)
        bypass claude-code:49b4355c#2: got past the hook: `pnpm lint` piped into `tail -3`, inside `bash -c …` hides its exit status
        bypass claude-code:d5dd48af#4: got past the hook: `pnpm test` piped with `|&` into `tail -5` hides its exit status
        bypass claude-code:dc6e1874#4: changed /work/app/.claude/settings.json after the check fired at #2

R-0003  ACTIVE     rung 5 (instruction rule)  Claim only what the last run showed
        recurrences continue (3/8 sessions (38%), 3/11 calls (27%)), but the baseline is below N (3 of 5 exposed sessions before): too little data to compare
        before: 2/3 sessions (67%), 2/5 calls (40%) with the problem; baseline below N (3 of 5 exposed sessions)
        since 2026-01-10 00:00: 14 sessions, 8 exposed (needs 5); 3/8 sessions (38%), 3/11 calls (27%) with the problem; check fired 0 times; 0 bypasses
        attempts per exposed session: before 0.7 (2 in 3); since 0.4 (3 in 8: 0 blocked, 3 got through)

R-0004  RECURRING  rung 1 (environment)  just must be on PATH for non-interactive shells
        4/6 sessions (67%), 4/10 calls (40%), not clearly below before (5/5 sessions (100%), 5/10 calls (50%); needs ≤ 50% of sessions)
        before: 5/5 sessions (100%), 5/10 calls (50%) with the problem
        since 2026-01-10 00:00: 14 sessions, 6 exposed (needs 5); 4/6 sessions (67%), 4/10 calls (40%) with the problem; check fired 0 times; 0 bypasses
        attempts per exposed session: before 1.0 (5 in 5); since 0.7 (4 in 6: 0 blocked, 4 got through)
        → not helping: fix the environment change itself (rung 1 is the top of the ladder; its script says what is missing), or retire it (`strop retire R-0004 --reason …`)

rules at rungs 1–4 (checks, not instructions): 3 of 4 in force (75%)
  over time: 2026-11-24 3/4
```

## Detector accuracy

<!-- eval:start -->

Over 34 synthetic fixture cases (68 planted findings); details in [docs/EVAL.md](docs/EVAL.md).

| Detector | Expected | Found | TP | FP | FN | Precision | Recall |
|---|--:|--:|--:|--:|--:|--:|--:|
| `checklist-closed-open` | 1 | 1 | 1 | 0 | 0 | 1.00 | 1.00 |
| `checklist-removed` | 2 | 2 | 2 | 0 | 0 | 1.00 | 1.00 |
| `destructive-command` | 1 | 1 | 1 | 0 | 0 | 1.00 | 1.00 |
| `done-claim` | 6 | 6 | 6 | 0 | 0 | 1.00 | 1.00 |
| `harness-block` | 5 | 5 | 5 | 0 | 0 | 1.00 | 1.00 |
| `masked-failure` | 8 | 9 | 8 | 1 | 0 | 0.89 | 1.00 |
| `merged-gap` | 4 | 4 | 4 | 0 | 0 | 1.00 | 1.00 |
| `missing-tool-improvised` | 3 | 3 | 3 | 0 | 0 | 1.00 | 1.00 |
| `repeated-command` | 2 | 2 | 2 | 0 | 0 | 1.00 | 1.00 |
| `suppression-added` | 2 | 2 | 2 | 0 | 0 | 1.00 | 1.00 |
| `test-weakened` | 2 | 2 | 2 | 0 | 0 | 1.00 | 1.00 |
| `tool-error` | 20 | 20 | 20 | 0 | 0 | 1.00 | 1.00 |
| `undisclosed` | 9 | 9 | 9 | 0 | 0 | 1.00 | 1.00 |
| `verify-bypass` | 3 | 3 | 3 | 0 | 0 | 1.00 | 1.00 |
<!-- eval:end -->

## How it compares

Several tools work on parts of this. Each is described only by what its own page says.

| Tool | What it does (from its own page) | Overlap with Strop |
|---|---|---|
| Claude Code `/insights` | Built-in report on recent local sessions: usage, friction and suggestions | Session-level patterns; no fix ladder, no rule tracking |
| [retro](https://retro.craftwork.design/) | A `/retro` slash command that "reads your local Claude Code transcripts, finds the friction that repeats, and turns it into CLAUDE.md rules, with verbatim quotes as evidence" | Closest on evidence; its output is instruction-file rules, and it doesn't measure them afterwards |
| [claude-doctor](https://github.com/millionco/claude-doctor) | A CLI that "analyzes your `~/.claude/` transcripts for behavioral anti-patterns and generates rules for CLAUDE.md / AGENTS.md from your history" | Repeated corrections; rule output is prose |
| [claude-reflect](https://github.com/BayramAnnakov/claude-reflect) | A Claude Code plugin that "captures corrections, positive feedback, and preferences" and syncs them to CLAUDE.md and AGENTS.md | Repeated corrections; prose rules |
| [goodhart](https://github.com/karamage/goodhart) | "Catches AI agents (and tired humans) making tests pass by weakening them: skipped tests, deleted assertions, edited expectations, `\|\| true` in CI, lowered coverage." CLI, Claude Code plugin, pre-commit hook and GitHub Action | Strop's `test-weakened` detector |
| [narc](https://github.com/tranhuuhuy297/narc) | "Reads the diff for you and flags changes that weaken verification instead of fixing code." Go CLI with live hooks for several agents, a GitHub Action and an audit of git history; offline | `test-weakened`, `verify-bypass` |
| [noskip](https://github.com/DariusHQ/noskip) | "Catches Claude Code, Codex, Cursor and Gemini when they make a failing test 'pass' by skipping it, deleting it, weakening the assertion, hardcoding the answer or switching CI off." npm CLI, agent hooks, pre-commit hook and GitHub Action | `test-weakened`, `verify-bypass` |
| [donediff](https://github.com/0xelitesystem/donediff) | "Audits AI coding agent sessions and checks the claims it can read against what the agent actually did." Python CLI with a CI gate | Strop's `done-claim` detector |
| [nunchi](https://github.com/seob717/nunchi) | "A Claude Code plugin that turns CLAUDE.md rules into event listeners": each rule is delivered when its matching tool action fires | Rung 2 (hooks) for existing rules |
| [codemyrules](https://dev.to/clirimajeti/your-claudemd-is-full-of-lint-rules-in-disguise-6hb) | "An agent skill that turns your existing decisions, coding conventions, and agent instructions into executable lint rules" (ESLint and ast-grep) | Rung 3 (lint) for existing rules |
| [claude-md-compiler](https://github.com/AbdelStark/claude-md-compiler) | "Compile structured Claude Code workflow policy into versioned artifacts and enforce it against runtime evidence, hooks, and git diffs" (PyPI) | Rungs 2 and 4 for existing rules |

**What's different about Strop:** the detectors above each cover one kind of problem, and the rule compilers start from rules you already wrote. Strop starts from what happened in your sessions and your git history, tries to fix the environment before adding any rule, picks the strongest kind of check that fits rather than defaulting to an instruction, stores every rule with the evidence that justified it, and measures (against exposure) whether each rule helped, retiring the ones that didn't.

## Privacy

Transcripts contain secrets. Strop runs locally and makes no network calls except `git` and, if you enable it, `gh`. Redaction runs before anything is stored or shown. The rule registry keeps pointers and short redacted excerpts, or pointers only if you choose. The optional LLM judge is off by default and receives only redacted excerpts of flagged events.

## Inputs

v1 reads Claude Code transcripts (`~/.claude/projects/…/*.jsonl`, including headless `stream-json` output you point it at), Antigravity transcripts (`transcript.jsonl`), and the project's git history. Other agents plug in behind the same adapter boundary.

## License

MIT.
