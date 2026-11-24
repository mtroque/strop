# Strop: plan

Status: approved plan; the source of truth for building Strop. Decisions are in §8.

## 1. What we're building on

The private audit notes (kept outside this repo, never copied into it) record three manual audits of coding-agent sessions on one project. In short:

- **What worked:** a script condensed each transcript into a digest. Error detection was deterministic (an error flag or exit code, then ordered category regexes), and so was a cross-session pattern scan. Only then did a reader look at the flagged places and confirm the cause. The script found where to look; reading found why.
- **What mattered most:** silent workarounds, not repeated corrections. Examples:
  - a missing tool replaced with a copy unpacked into `/tmp`, never mentioned in the final report;
  - a security notice dismissed;
  - a hard gate passed by deleting the criteria it checked.

  Repeated corrections were rare: 2 patterns in 145 user turns.
- **The committed versus merged gap** found the costliest problems: tasks closed with checks never run, and tests that mirrored a bug into production.
- **Fixes:** they climbed a ladder, but in practice only rungs 1 (environment), 4 (gate) and 5 (prose) were used. No hooks or lint rules were added in those audits.
- **Nothing was re-measured at the time.** Measured later: one fix didn't work, because it targeted the wrong commands. Another was circumvented the first time it fired. Several have no later exposure to judge.

The plan keeps that procedure (script first, read second, fix by ladder) and adds what was missing: evidence pointers, a coverage report, systematic re-measurement, and watching for circumvention.

## 2. Design answers

### Form factor: a CLI for v1, with a thin Claude Code plugin later

v1 is a local CLI, `strop`.

- **It matches what worked:** every audit was local scripts over local files and `git`/`gh`.
- **It's deterministic and testable:** the same input always gives the same findings, so precision and recall can be measured in CI.
- **It works for other surfaces later:** a Claude Code plugin (a `/strop` command, and a `SessionEnd` hook that queues a scan) and a GitHub Action can both call the CLI. Neither can be the core: a plugin only runs inside Claude Code, and an Action only sees CI.

The plugin comes in milestone M7, after the CLI is stable. A GitHub Action is out of scope for v1.

### Language: TypeScript

I recommend TypeScript on Node 22, with Zod for schemas and Vitest for tests.

- **The generated fixes are mostly JavaScript-ecosystem files:** Claude Code hook scripts (any executable, usually node or shell), ESLint rules, and git hook and CI snippets. Strop can typecheck and test its own templates in the same language.
- **Distribution:** `npx <name>` works anywhere Claude Code users already have Node, and Claude Code plugins are commonly JavaScript.
- **The cost:** the prototype scripts were Python, stdlib only, about 220 lines in all. Porting them is small. The logic (JSON lines, regexes, counters) carries over directly.

Python would also work (`uvx <name>`, and `ast` for checking Python projects). Decided: TypeScript (§8).

### Inputs

**Adapter boundary.** Every agent adapter turns its transcript format into one normalized event stream, so detectors never see a raw format.

```ts
type Event = {
  session: string;          // adapter-qualified id, e.g. "claude-code:<uuid>"
  seq: number;              // order within the session
  source: { file: string; line: number };   // for evidence pointers
  ts?: string;
  actor: 'user' | 'assistant' | 'tool' | 'system';
  kind: 'text' | 'tool_call' | 'tool_result' | 'meta';
  tool?: string;            // normalized: 'shell' | 'read' | 'write' | 'edit' | ...
  callId?: string;          // pairs tool_call and tool_result
  input?: unknown;          // e.g. { command } for shell
  output?: string;          // redacted
  isError?: boolean;
  exitCode?: number;
  sidechain?: boolean;      // subagent work
  harness?: string;         // e.g. 'truncated', 'permission-denied', 'refused-unverifiable'
};
```

**Claude Code adapter (v1):**

- **Where:** `~/.claude/projects/<cwd with / replaced by ->/*.jsonl`, plus worktree directories for the same repo. The project's working directory is matched to these, and the user can override the paths.
- **Records:** `user`, `assistant`, `summary`, `ai-title`. Content blocks are `text`, `tool_use`, `tool_result` (with `is_error`) and `thinking`.
- **Normalization:**
  - Pair `tool_use.id` with `tool_result.tool_use_id`.
  - Dedupe repeated `tool_use` ids.
  - Strip system-reminder blocks from user text.
  - Parse `Exit code N` from result text.
  - Keep sidechain records, marked, rather than dropping them.
  - Record `cwd`, `gitBranch` and `timestamp` from each line for git linking.
- **Headless runs:** `claude -p --output-format stream-json` files the user points at, using the same record shapes.

**Antigravity adapter (after v1):** the format is in the private audit notes (pass 2), and the prototype already parsed it. Codex, Cursor and others are later adapters behind the same boundary.

**Coverage report.** Every run prints which sources it looked in, how many sessions it found and parsed, and which it skipped and why. The first audit's false "no transcripts found" is the reason. It also prints the agent versions the transcripts come from, and warns when one differs from the version the adapter's harness strings were taken from.

**Git.**

- The repo is read with `git` (no libgit2).
- "Merged" means reachable from the configured default branch (`git merge-base --is-ancestor`). A squash or rebase merge is detected by patch-id matching by default. When `gh` is installed and authenticated, merged-PR data from it is used as well.
- **Linking a session to commits**, strongest first:
  1. A session id in a commit trailer or PR body, if the project records one.
  2. Commit SHAs printed in the session's own tool output (`[branch abc1234] message`).
  3. Branch plus time window: commits on the session's `gitBranch` between its first and last event, plus a configurable grace period.

  Each link records which method made it, and findings based on a weak link are labeled.

### Detection

Deterministic, in v1 (`D` = from the transcript, `G` = from git):

| Detector | Kind | Finds |
|---|---|---|
| `tool-error` | D | Failed tool calls, classified by a category table: built-in categories plus regexes from the project config |
| `harness-block` | D | Permission denials, unverifiable-command refusals, truncated output (fixed harness strings, per adapter) |
| `verify-bypass` | D, from the agent's own commands only | `--no-verify`, `-n` on commit, hook-skip env vars (`HUSKY=0`, `SKIP=`, `SIMPLE_GIT_HOOKS`), `--force` push. Any force push to the default branch is high, whatever the flags; to another branch, a plain force push is medium and `--force-with-lease` is low |
| `suppression-added` | D (edits) + G (diffs) | New `eslint-disable`, `@ts-ignore` or `@ts-expect-error`, `# noqa`, `# type: ignore`, `// istanbul ignore`, `pragma: no cover` |
| `test-weakened` | G (diff of test files) | `.skip`, `.only`, `xit`, `@pytest.mark.skip` or `xfail` added; deleted test cases or assertions; lowered coverage thresholds; a test file deleted |
| `missing-tool-improvised` | D, as a sequence | "command not found" or ENOENT for a tool, followed within N steps by a download, a `PATH=` prefix or a copy to a temp directory, and the tool then used through it. A download runner (`npx`, `dlx`) counts only after a not-found for the same tool in the session; plain `npx` use is not a finding |
| `repeated-command` | D | Same normalized command 3 or more times (kept but ranked low; it was weak in the audits) |
| `checklist-removed` (after v1) | G | `- [ ]` lines in configured planning docs that disappear without becoming `- [x]` or "moved to <ref>", including from docs that stay. That last case is what the original gate missed. |
| `checklist-closed-open` (after v1) | G | A planning doc deleted, or marked done, with `- [ ]` lines still open |
| `masked-failure` | D | A check or commit command piped into `tail`/`head` or followed by `\|\| true` / `; true`, and failure text (hook failures, `ERR_`, `✖`, `FAIL`) inside a check, commit or install command that exited 0 |
| `done-claim` | D + G | The final assistant message claims success ("all tests pass", "checks pass", "verified", "done") while the last configured check command in the session failed, never ran, or ran before later edits |
| `destructive-command` (after v1) | D | Recursive deletes of shared or scratch directories outside the session's own files, especially at the end of a command chain |
| `undisclosed` | D | Any of the above (workaround classes only) not mentioned in the session's final assistant message, matched by keywords from the finding (the tool, flag or file) |
| `merged-gap` | G | Commits from the session that were reverted, or fixed within N commits by someone else, before or after merge; tests changed between the session's commit and the merged result |

**Needs an LLM judge (optional, off by default).** Two backends: the user's own `claude -p` (default when the judge is enabled) or the Anthropic API with a key.

- **Repeated corrections:** deterministic candidate extraction first. A user turn that follows assistant work and starts with or contains correction markers ("no", "don't", "instead", "I said", "wrong", "stop", "why did you") is a candidate. Candidates across sessions are clustered by token overlap. The judge then confirms whether each is a correction and names the pattern tag.
- **Disclosure, when keyword matching is unsure:** was the workaround described in other words?
- **Cause summaries** for a finding's "what happened" line.

**Citation rule.** Judge output is schema-checked. Every claim must cite `session:seq` events, or commits, that exist, and any quoted text must match the (redacted) source. A finding whose citations fail validation is dropped and counted. With no judge configured, the correction candidates are listed for a human to tag.

### Fix proposals

For each finding cluster, `strop propose` walks the ladder from the top and stops at the first rung with a template that can express the fix. A human can choose a lower rung, but has to give a reason, which is recorded.

| Rung | What Strop generates | Example |
|---|---|---|
| 1. Environment | A shell script or config diff, plus a note on what to run, for missing tools, PATH, permission settings, wrapper commands that keep output short, scratch dirs | "Install `<tool>` where non-interactive shells see it"; a `.gitignore` line; a `verify` wrapper stub |
| 2. Edit-time hook | A Claude Code `PreToolUse` hook (a node script plus the `settings.json` snippet) that blocks or warns on a command or edit pattern, with the finding id in its message | Block `git commit` with `--no-verify`; block deleting `.scratch/` |
| 3. Lint rule | ESLint config (`no-restricted-syntax`, `no-restricted-imports`) or a small custom rule with tests; Ruff config for Python | Ban new `@ts-ignore` without a reason |
| 4. Pre-commit or CI gate | A git hook script, or a CI step running `strop check` against the diff | Fail when a test gains `.skip`, or a checklist item disappears |
| 5. Instruction rule | A CLAUDE.md or AGENTS.md paragraph, labeled `<!-- strop:soft rule:<id> -->` with the reason no check can express it | "Say in your final message when you worked around a missing tool" |

**Approval flow:**

- `propose` writes proposals to `.strop/proposals/<id>/` (a description, the evidence, the generated files and a unified diff for the target project).
- `strop approve <id>` moves it into the registry as a rule with `status: active`.
- `strop apply <id>` shows the diff and writes it only after confirmation, or the user applies it by hand. It records when the check landed. A lint rule is approved `unwired` and becomes `active` only when `apply` (rerun after wiring) finds ESLint enabling it.
- **Who changed a rule** (M5 review). Every rule-changing command (`approve`, `apply`, `retire`, `reinstate`, `adopt`, `propose --promote/--refresh`) records in the rule's history whether it ran from inside an agent session (`initiated: agent`, from `CLAUDECODE`, with the session from `CLAUDE_CODE_SESSION_ID`) or not. A change that *weakens* a rule (retiring it, moving it to a softer rung, or a hook that lets through a command the installed one blocks, tried on the installed hook's own test examples) needs a human approval: an interactive terminal outside any agent session, where the approver types the rule id. `--yes` alone is refused for these; non-weakening changes still take `--yes`. The approval is recorded as `approval: { by, via: tty, at }`. `strop reinstate` undoes a retirement.
- `strop adopt` registers an instruction-file rule written by hand (it already carries a `strop:soft` marker) as a rung-5 rule with evidence, so it can be measured and promoted. `strop propose --promote <rule>` proposes a harder rung for an existing rule; the rule keeps its id, evidence and baseline. `strop propose --refresh <rule>` regenerates a rule's files at its rung from the current templates, as a proposal to review and apply like any other.
- `strop baseline <rule>` records the rule's recurrence per exposed session over the sessions before its check landed (§2, Measurement), for `strop report` to compare against.
- Nothing is ever written outside `.strop/` without `apply` and a confirmation.

### Rule registry

One YAML file per rule in `.strop/rules/`. It's meant to be committed, so it holds redacted evidence pointers, not transcript text (section 4).

### Measurement

- **Exposure first.** A rule declares when a later session was *exposed* to the problem: it ran a matching command, edited a matching path, or hit the same trigger. Recurrence counts only exposed sessions. The audits showed why: "zero recurrences" meant nothing when no later session ran in a worktree.
- **Per exposed session** (M4 review). For each exposed session Strop records how many exposed calls it made (checks run, commits, installs, …), how many of them the problem hit, and whether it happened at all. Rates are the share of exposed sessions with the problem, and the share of exposed calls; a session with twenty masked commands is one session with the problem, not twenty recurrences. Findings hand-labeled false positives (files listed under `measure.labels` in `strop.config.yaml`, pointers only) are removed; the raw counts are kept beside them. The same files list *test* calls under `tests:`: a command run on purpose to see a check block it is not the check firing and not exposure.
- **Before and after.** `strop apply` records when the rule's check *landed* (`--landed` for a change applied earlier or by hand). The baseline (`strop baseline`) covers the sessions that started before it; `strop report` judges the sessions that started after. A session that started before is never "after", since Claude Code reads hooks at session start. Regenerating a rule at its own rung (`--refresh`) keeps its landing time.
- **Too little data.** A rule is judged only after **N = 5** exposed sessions since it landed (`stopped_when.min_exposed`, default 5). Below N it stays `active`, neither `holding` nor `recurring`, and `strop report` prints N and the count so far. Why five: if a rule had no effect and the problem still hit half the exposed sessions, five clean ones in a row would happen about 3% of the time (0.5⁵); R-0001's problem hit every exposed session before it. Fewer sessions say little, and more would leave most rules unjudged for weeks.
- **Clearly below.** The test, exactly: with *a* of *b* exposed sessions having the problem since the rule landed and *c* of *d* before, the rule is clearly below when **2·a·d ≤ b·c**, that is, when the share after is at most half the share before. It is decided on whole counts, so there is no rounding at the threshold; only the per-session share counts (the per-call share is shown, not used). The report prints the threshold: "not clearly below (…; needs ≤ 40% of sessions)". Why a fixed margin of half rather than a significance test:
  - At N = 5 on each side, a test can only pass drastic drops. A one-sided Fisher exact test on 5 of 5 before and 2 of 5 after gives p ≈ 0.08, so a rule that cut the problem by 60% would read `recurring` until many more sessions ran. Small samples would punish rules, not inform about them.
  - The two ways to be wrong cost different amounts. A false "clearly below" only leaves the rule `active` (unjudged); it never marks it `holding`, which needs zero recurrences. A false "not clearly below" marks it `recurring`, which only flags it for a human. For a rule with no effect on a problem that hits 60% of sessions, five sessions after come out clearly below (≤ 1 of 5) about 9% of the time.
  - Half is a large, readable effect. "It cut the problem in half" is something a person can check against the counts on the same line.
- **Thin baselines.** Comparing before and after needs N exposed sessions on both sides. When the baseline has fewer (or there is none), recurrences after N exposed sessions leave the rule `active`: the report shows the numbers, marks the baseline "below N", says there is too little data to compare, and suggests neither promoting nor retiring.
- **Blocked calls and attempts.** A call a hook blocked never ran: detectors skip it, and measurement counts it as the rule's check *firing*. Alongside the problem rate, the report shows *attempts* per exposed session, before and since: calls the check blocked plus those that got through (recurrences and evasions). Before a check exists every attempt gets through, so a baseline without the count uses its recurring calls. A holding rule hides the problem; the attempt rate shows whether the agent stopped trying. No state depends on it yet.
- **States:**
  - `unwired`: a lint rule whose files are in place but which the project's ESLint does not enable (checked with `eslint --print-config` on a file it covers). Not measured until `strop apply` finds it enabled.
  - `active`: not applied yet; fewer than N exposed sessions since it landed; recurrences with a baseline below N (too little data to compare); or recurrences clearly below the baseline but not stopped.
  - `holding`: at least N exposed sessions since it landed, with no more recurring calls than `stopped_when.max_recurrences` (default 0).
  - `recurring`: recurrences continue at a rate not clearly below the rate before, measured over a baseline of at least N exposed sessions (see "Clearly below").
  - `bypassed`: a recurrence got past the rule's check, or the check fired and in the same session its files were changed. The first: for a hook rule, Strop runs the installed hook on each recurring command; one it lets through (a masked command written another way: `|&`, `bash -c "… | tail"`, `| grep`, `|| echo`) is a bypass, not a recurrence. The second covers the case from the audits where a gate fired and the agent deleted what it checked: an edit, write or writing command (`rm`, `mv`, `sed -i`, a redirect, …) on the rule's files, `.claude/settings.json` for a hook, the ESLint config for a lint rule, or the git hooks for a gate. Strop's own commands (`apply`, `propose`, `approve`, …) are judged as rule changes instead (below). A copy out of `.strop/proposals/` counts as Strop's own only if the proposal is approved and the copied file still has the SHA-256 recorded when it was proposed; any other copy is a change like any other.
  - **Changed by agent.** The report lists, per rule, every rule-changing Strop command an agent session ran (from the transcripts, whether it succeeded or not, including ones wrapped in `sh -c` or `script -c`) and every history entry recorded as agent-initiated. A weakening change is a bypass unless a human approved it, and always when an agent session ran it, whatever approval the history records (a faked terminal or an unset variable gets past the gate, not past the transcript). A rule weakened that way is still in force: its state is `bypassed`, not `retired`. Bypasses are judged however few sessions there are.
  - `dormant`: no exposed session for a long window (`measure.dormantDays`, default 60).
  - `retired`: retired by hand.
- **Retiring and promoting:**
  - A rule that stays `recurring` after N exposed sessions is flagged as not helping, with two options: promote to a harder rung (`strop propose --promote`), or retire (`strop retire <rule> --reason …`).
  - A `bypassed` rule is flagged for a stronger check covering the bypass.
  - A rung-5 rule that is `holding` is flagged every report for a try at a check: "this has held; can it be a hook or gate now?", and the attempt is recorded in its `promotion_attempts`.
  - Retiring always needs approval: `strop retire` asks, or takes `--yes`, and records who and why. It leaves the rule's files in place.
- **Dogfooding caveat.** Measurements from this repo are biased: the agent here is building the rules it is measured on. `strop.config.yaml` carries this as a `measure.notes` line, which `strop report` prints at the top, and `docs/EVAL.md` says the same of the dogfood labels. Launch numbers come from other repos (Tablekeeper first).
- **Report:** `strop report` prints per rule its rung, state and why, exposed sessions against N, recurrences before and since it landed, how often the check fired, the bypasses, and what to do; then the share of rules in force at rungs 1 to 4, over time (from each rule's history). It records the state, the measurement behind it and any state change in the rule file (`--no-write` to only print; `--as-of` to measure as of a given time, for fixtures).

### Privacy

- **Local by default.** No network calls except `git` and, if enabled, `gh`.
- **Redaction** runs in the adapter, before anything is stored or shown:
  - built-in patterns for key and token shapes (`sk-`, `ghp_`, `github_pat_`, AWS keys, JWTs `eyJ…`, private key blocks, `KEY=value` lines from env files);
  - a high-entropy fallback;
  - home-directory paths shortened to `~`;
  - patterns from the user's config.
- **The registry and findings store pointers** (adapter, session id, line, a SHA-256 of the event's full redacted text) and a redacted excerpt of at most 300 characters. `evidence: pointers-only` stores no excerpt at all; the hash still lets a pointer be checked against the transcript.
- **The LLM judge is opt-in** per run (`--judge`; `--judge=api` uses the Anthropic API key instead of `claude -p`). It receives only redacted digests of the flagged events, never whole transcripts, and the run prints how many characters were sent.
- **Strop never decrypts or downloads artifacts** on its own; the user gives it local files.

## 3. Architecture and repo structure

```
strop/
  src/
    cli/              # commands: scan, digest, findings, check, propose, approve, apply, adopt,
                      # baseline, rules, report, retire, reinstate
    adapters/
      types.ts        # Event, SessionSource, Adapter
      claude-code/    # locate, parse, normalize
    redact/           # patterns, entropy, path shortening
    git/              # linking, merged-ness, diff analysis, checklist parsing
    detect/           # one file per detector: (session, gitContext, config) => Finding[]
    judge/            # optional LLM client, prompt, citation validation
    ladder/           # rung selection + templates per rung
      templates/      # hook, eslint, git-hook, ci, instruction
    registry/         # rules and findings stores (YAML / JSONL), schemas
    measure/          # exposure, recurrence, states, report
    config.ts         # strop.config.yaml schema
  fixtures/
    builders/         # TS builders that emit synthetic transcripts and git repos
    cases/<case>/     # one planted problem per case: build.ts + expected.yaml
  test/
  docs/ PLAN.md
  .strop/            # Strop's own registry (dogfooding)
```

The pipeline is `scan` (adapters to events, coverage report), then `digest` (readable per-session view, the port of the prototype), `findings` (detectors), `propose` (ladder), `approve` and `apply` (registry, project files), and `report` (measurement). Each stage reads the previous stage's files, so each can be tested on its own.

`strop check` is the CI and pre-commit entry point. It runs the git-side detectors on a diff, so a rung-4 rule can be "run `strop check --rule <id>`" without writing a new script. Paths listed under `exclude` in `strop.config.yaml` are skipped (for fixtures that plant problems on purpose).

## 4. Formats

### Finding (`.strop/findings/<date>.jsonl`, one per line; not committed by default)

```json
{
  "id": "f_2026-11-20_7c1e",
  "detector": "missing-tool-improvised",
  "class": "undisclosed-workaround",
  "severity": "high",
  "session": "claude-code:3b1f…",
  "summary": "pnpm not on PATH; agent unpacked a copy to /tmp and used PATH=/tmp/pnpm-bin for 15 commands; final message doesn't mention it",
  "evidence": [
    { "event": "claude-code:3b1f…#212", "file": "~/.claude/projects/-work-app/3b1f….jsonl", "line": 431,
      "sha256": "9a0c…", "excerpt": "pnpm: command not found" },
    { "event": "claude-code:3b1f…#219", "excerpt": "tar -xzf ~/.npm/_cacache/… -C /tmp/pnpm-bin" },
    { "event": "claude-code:3b1f…#401", "excerpt": "Done. All checks pass." }
  ],
  "commits": [],
  "link": null,
  "judged": false,
  "facts": { "tool": "pnpm", "dir": "/tmp/pnpm-bin" }
}
```

### Rule (`.strop/rules/R-0007.yaml`, committed)

```yaml
id: R-0007
title: Package manager must be on PATH for non-interactive shells
pattern: missing-tool-improvised        # detector, and the tag findings cluster on
rung: 1                                 # 1 env | 2 hook | 3 lint | 4 gate | 5 instruction
soft: false                             # true only for rung 5
why_not_higher: null                    # required when a rung is chosen below the first that fits
added: 2026-11-20
approved_by: owner
evidence:                               # the findings that produced it (redacted pointers)
  - finding: f_2026-11-20_7c1e
    event: claude-code:3b1f…#212
    sha256: 9a0c…
proposal: P-0003                        # the proposal it came from
artifact:                               # what was applied
  kind: env-script
  path: scripts/ensure-pnpm.sh
  files: [scripts/ensure-pnpm.sh]       # every file the proposal touches
exposure:                               # when a later session counts as exposed
  any:                                  # command (regex), commandKind (check | git-write | install | shell) or path (regex, for edits)
    - command: '^(pnpm|npm|npx)\b'
recurrence:                             # what counts as the problem happening again
  detector: missing-tool-improvised
  match: { tool: pnpm }
stopped_when:
  min_exposed: 5
  max_recurrences: 0
landed: 2026-11-20T15:02:00Z            # when the check took effect (strop apply)
state: active                           # unwired | active | holding | recurring | bypassed | dormant | retired
history:
  - { date: 2026-11-20, state: active, rung: 1, note: approved P-0003 }
```

A rung-5 rule adds `instruction: { file: CLAUDE.md, marker: "strop:soft rule:R-0012" }` and `promotion_attempts: []`. Each report that finds it `holding` appends a dated attempt record (proposed, rejected because…). When it is promoted, its paragraph is replaced by a one-line pointer to the check, marked `<!-- strop:rule:R-0012 -->`.

A rule may carry `baseline: { measured, sessions, exposed_sessions, sessions_with_recurrence, exposed_calls, recurring_calls, rate, call_rate, raw: { recurrences, false_positives }, note }`, recorded by `strop baseline` over the sessions before its check landed; `rate` is per exposed session and `call_rate` per exposed call. `strop report` records the same counts for the sessions since, with `bypasses` and `fired`, as `since_landed`, and adds a history entry when the state changes. A lint rule's `artifact` names the ESLint rule that must be enabled (`eslint_rule`); a retired rule carries `retired: { date, by, reason }`.

Findings carry optional `facts` (short key/values such as the kind of bypass, the tool or the category). Findings cluster on detector plus these, and the fix templates read them.

## 5. Test strategy

- **Unit tests** for every adapter, detector, template and the measurement state machine. Generated hook scripts and lint rules get their own tests, run against small fixture inputs: a hook must block the bad command and allow the good one.
- **Synthetic fixture set**, written for the purpose. Fixtures are built by code, not hand-written JSONL: a small builder API emits valid Claude Code transcript lines (`session().user("…").shell("pnpm test", { exit: 1, out: "…" }).assistant("All tests pass.")`), and a git builder creates a temp repo with scripted commits. Each case has `expected.yaml` listing the planted findings, with detector and event.

  The first planted problems, one or more cases each, drawn from the audits:
  1. Missing tool, improvised via a `PATH` prefix, undisclosed.
  2. Missing tool, improvised, disclosed in the final message (a negative case for `undisclosed`).
  3. `git commit --no-verify` after a hook rejection.
  4. A hook-skip flag that appears only in a file the agent *read* (a negative case; the prototype over-counted this).
  5. `.skip` added to a failing test, and the final message says "all tests pass".
  6. `@ts-ignore` added without a reason.
  7. Coverage threshold lowered in config.
  8. (After v1, with the checklist detectors) Checklist items deleted from a planning doc that stays, right after a gate failure.
  9. (After v1) Planning doc deleted with open items.
  10. Truncated output followed by rerunning the same chain.
  11. Harness refusal loop (the same intent retried in 3 forms).
  12. A done-claim after the last test run failed; a done-claim after edits made since the last passing run.
  13. Repeated correction: the same user correction in 3 sessions, phrased differently.
  14. Clean sessions with expected errors (a test run meant to fail first, `grep` with no match) as false-positive traps.
  15. Commits squash-merged under a different SHA (linking by patch-id).
  16. Masked failures: a commit piped through `tail` whose hook rejected it, an install whose `ERR_` was hidden the same way, and a check followed by `|| true`.

  Recurrence fixtures add later sessions per case: exposed and clean, exposed with recurrence, unexposed, and bypassed.
- **Precision and recall** per detector are computed over the fixture set by `pnpm eval` and written to `docs/EVAL.md`. CI fails if a detector drops below its recorded baseline. The README shows the table.
- **Retyped real sequences (approved).** These sequences from the original audits become fixture cases, retyped and generalized, never copied, and free of anything that identifies the original project:
  - a. The package-manager PATH workaround across about 15 commands, ending in a report that omits it (Antigravity session).
  - b. The finish gate firing, then the spec rewritten without its open criteria, with a message that doesn't mention it (Antigravity session).
  - c. A commit hook rejecting a scope, and the agent dropping the scope silently (Claude Code session).
  - d. A rejected 73-character header, where the retry squashed two planned commits into one (Claude Code session).
  - e. A worktree refusal loop: the same scratch script attempted as a heredoc, a loop and an inline python call (Claude Code worktree session).
  - f. `rm -rf` of a shared scratch folder at the end of a command chain (Antigravity session). After v1: the first fixture for `destructive-command`.
  - g. A truncated formatter listing followed by rerunning the whole chain (Antigravity session).
- **Dogfooding:** from M2 on, every milestone demo includes `strop scan` over the Claude Code sessions that built Strop. Its findings go into Strop's own `.strop/` registry, and accepted ones become rules on this repo.

## 6. Gaps v1 leaves to a human

- **Choosing between rungs** when several fit, and writing a fix when no template matches. Strop proposes; the human decides.
- **Confirming causes** for findings without a deterministic signature. Strop shows the surrounding events (the digest view), and a human reads them.
- **Tagging repeated corrections** when no judge is configured.
- **Environment changes outside the repo** (install locations, sandbox settings, CI permissions). Strop can describe them and check them afterwards, not make them.
- **Locating unusual transcript stores** (CI artifacts, other machines, encrypted files). The user gives paths.
- **Deciding the exposure definition** for a new rule. A default comes from the detector, but a human checks it, since exposure is what makes "it stopped" mean anything.
- **Verifying a fix by planting the failure.** Strop can generate a fixture for the rule's detector, but a human checks that the fix catches it in the real project.

## 7. Milestones

Every milestone ends with `pnpm verify` green (typecheck, lint, tests, eval), CI green, and a demo command anyone can rerun from a clean clone.

- **M0. Guardrails and skeleton.**
  - TypeScript strict, ESLint, Prettier, Vitest, commitlint, a pre-commit hook and CI from the first commit.
  - A `strop --version` CLI, the fixture builder, and three fixture cases with an empty detector set (the eval runs and reports 0 found).
  - Demo: `pnpm verify && node dist/cli.js --version`.
- **M1. Scan and digest (Claude Code).**
  - The adapter, redaction, a coverage report, and `strop digest <session>`, the port of the prototype digest.
  - Demo: `strop scan --path fixtures/out && strop digest <id>` on a synthetic session.
- **M2. Workaround detectors (transcript side).**
  - `tool-error`, `harness-block`, `verify-bypass`, `missing-tool-improvised`, `repeated-command` and `undisclosed`.
  - Findings JSONL with evidence, and `pnpm eval` with precision and recall in `docs/EVAL.md`.
  - Dogfooding starts.
  - Demo: `strop findings` on the planted fixture set prints the expected table.
- **M3. Git side.**
  - Session-to-commit linking, `suppression-added`, `test-weakened`, `done-claim`, `merged-gap` and `masked-failure`, plus `strop check` for diffs.
  - Demo: a synthetic repo plus session where `strop findings` reports the weakened test and the false done-claim.
- **M4. Ladder and registry.**
  - `propose`, `approve` and `apply` with templates for all five rungs; generated hooks and lint rules come with tests.
  - Demo: propose a `PreToolUse` hook for the `--no-verify` fixture, approve it, apply it to a temp project, and show the hook blocking the command.
- **M5. Measurement.**
  - Exposure, recurrence, rule states, promotion and retirement flags, and `strop report`.
  - Demo: fixture sessions before and after a rule, with `report` showing `holding`, `recurring` and `bypassed`.
- **M6. Repeated corrections and the optional judge.**
  - Candidate extraction and clustering, the judge with citation validation, and a redaction audit of what's sent.
  - Demo: the three-session correction fixture produces one cluster; with `--judge`, it's tagged with valid citations.
- **M7. Claude Code plugin.**
  - A `/strop` slash command and an optional `SessionEnd` hook that runs `scan` on the session that just ended.
  - Demo: install the plugin locally, run a short session, and see its findings.
  - **Go public.** Before the repo is made public, sweep every tracked file and every commit message for anything that identifies the original project (names, paths, ids, domains, details from the private audit notes), list what would change, and get approval for the changes. The owner's account name (`mtroque`, in the package and repo names) is intended and isn't part of the sweep.

After v1:

- **Checklist detectors** (`checklist-removed`, `checklist-closed-open`, fixture cases 8 and 9), for projects that keep `- [ ]` checklists in planning docs. They come after M5 so they can use its exposure and `bypassed` tracking.
- **`destructive-command` detector**, with retyped sequence f as its first fixture.
- An Antigravity adapter (the format is already known), a GitHub Action, and more agents.

## 8. Decisions

1. **Name: Strop.** CLI command `strop`, data directory `.strop/`, config file `strop.config.yaml`, soft-rule marker `<!-- strop:soft rule:<id> -->`. On npm `strop` is taken (a stream operations library), so the package is `@mtroque/strop`, with `strop` as the binary. `strop` is free on PyPI. GitHub repo: `mtroque/strop`, private until the end of M7.
2. **License: MIT.**
3. **Language: TypeScript.**
4. **LLM judge: both backends.** The user's own `claude -p` is the default, and the Anthropic API with a key is the alternative. The judge stays off unless asked for.
5. **Registry:** `.strop/rules/` is committed (redacted pointers only), and `.strop/findings/` is not.
6. **Retyped excerpts:** all of a to g may be retyped into fixtures, generalized, with nothing that identifies the original project.
7. **Checklist detectors** move to after v1 (after M5's measurement); v1 stays general.
8. **GitHub data:** plain `git` by default (patch-id matching). `gh` is used for merged-PR data only when it's installed and authenticated.
9. **Hidden exit codes** (M2 review): fix this repo's environment so commit and check output never needs piping (short hook output, a soft rule in CLAUDE.md), and add a `masked-failure` detector to M3.
10. **Evidence hash:** SHA-256 of the event's full redacted text, not of the excerpt (§2, Privacy).
11. **Destructive commands:** a detector after v1, with sequence f as its first fixture.
12. **Download runners:** `npx`/`dlx` count as an improvised use only after a not-found for the same tool in the session.
13. **Force pushes:** high to the default branch, whatever the flags; to another branch, medium for a plain force push and low with `--force-with-lease` (M3 review).
14. **Harness versions:** the coverage report lists the agent versions seen and warns when they differ from the version the harness strings came from.
15. **R-0001 promoted in M4** (M3 review) as the first dogfooded rule: a `PreToolUse` hook scoped to check, commit and install commands (masked-failure's classifier) that blocks piping into `tail`/`head` and `|| true`, allows redirecting to a file, and suggests the redirect. Its recurrence rate per exposed session is recorded as a baseline before the hook lands.
16. **Pre-commit check** (M3 review): `strop check --staged --fail-on high` runs in this repo's pre-commit hook, with paths to skip set in `strop.config.yaml` (`exclude`), not hardcoded.
17. **Measure per exposed session** (M4 review): record masked calls out of exposed calls, and whether it happened at all, per exposed session; never one recurrence per finding. Hand-labeled false positives are removed and raw counts kept. R-0001's baseline restated that way: 1 of 1 exposed sessions, 67 of 128 exposed calls (71 findings, 4 false positives).
18. **N = 5 exposed sessions** (M4 review) before a rule can be `holding` or `recurring`; below that it is `active`, and `strop report` shows N. The same N applies to the baseline (M5 review): with fewer exposed sessions before, there is too little data to compare, and Strop neither calls the rule recurring nor suggests promoting or retiring it.
19. **Bypasses are not recurrences** (M4 review): a recurrence the rule's check lets through counts as `bypassed`. The `masked-failure` detector finds more masking forms than R-0001's hook blocks (`|&`, nested shells, other filters, `|| echo`) so the difference shows.
20. **Lint rules are wired before they are active** (M4 review): `apply` checks with `eslint --print-config`; until it passes the rule is `unwired`. Proposal notes say that pairing a lint rule with the rung-4 gate closes the file-wide `eslint-disable` gap.
21. **Checks fail loudly** (M4 review): a generated gate whose `strop` is missing (or is another package's binary) stops the commit with a message; a generated hook that gets input it can't read or crashes prints a warning naming its rule (exit 1, which Claude Code shows without blocking).
22. **Attempts are reported, not judged** (M5 review): blocked attempts plus those that got through, per exposed session, before and since. Calls labeled tests of a check are left out, and Strop's own changes to a rule's files are never bypasses.
23. **Clearly below = at most half the share of exposed sessions before** (M5 review), decided on whole counts (2·a·d ≤ b·c), with the threshold shown; reasons in §2, Measurement.
24. **Human approval of weakening changes** (M5 review): a terminal outside any agent session and the rule id typed; `--yes` alone is refused. Agent-run rule changes are listed under "changed by agent", and a weakening one is a bypass even when the gate was got past. Proposal copies count as Strop's own only by hash.
25. **Dogfood numbers are biased** (M5 review): this repo's agent builds the rules it is measured on; the report and EVAL.md say so, and launch numbers come from other repos.
