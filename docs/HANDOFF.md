# Handoff: M0–M7 and post-v1 detectors/adapter complete

For the next session. `docs/PLAN.md` stays the source of truth; this summarizes where things stand.

## State

- **Milestones M0 to M7 are built**, each with `pnpm verify` green and runnable demos (`pnpm demo:m4`, `pnpm demo:m5`, `pnpm demo:m6`, `pnpm demo:m7`; CI runs all of them).
- **M6 (repeated corrections & optional LLM judge):**
  - Deterministic candidate extraction and cross-session clustering (`src/judge/candidates.ts`), listing clusters for human tagging when `--judge` is off.
  - Optional LLM judge (`--judge` / `--judge=claude` for `claude -p`, `--judge=api` for Anthropic API) with Zod schema validation, citation verification against redacted events and linked commits, evidence-hash caching (`.strop/judge-cache.json`), and redaction auditing (`src/judge/audit.ts`).
  - Hand-labeled evaluation set (`fixtures/eval/corrections.yaml`, `fixtures/eval/judge-eval.ts`) reporting precision, recall, redaction audit, cost, and time per session for both `claude -p` and API paths.
  - Judge-off invariance verified by tests: M0–M5 deterministic detection is unchanged when `--judge` is omitted.
- **M7 (Claude Code plugin & go-public sweep):**
  - Plugin package in `plugin/` (`/strop` slash command and `SessionEnd` hook running `strop scan`) plus `strop plugin install [--with-session-end]` and `strop plugin status`.
  - Go-public identifying-details sweep script (`scripts/public-sweep.ts`) scans every tracked file and git commit for personal emails, private-notes references, and optional extra terms (`--terms-file`) without modifying git history.
- **Post-v1 detectors & adapter:**
  - `checklist-removed`, `checklist-closed-open` (git-side + `strop check` + rung 4/5 ladder templates; fixture cases 8 & 9).
  - `destructive-command` (transcript-side + rung 5 template; retyped sequence `f`).
  - Antigravity adapter (`src/adapters/antigravity/`) registered alongside Claude Code.

## Pending Human Decisions (before going public)

- Run `tsx scripts/public-sweep.ts` (optionally with `--terms-file`) to confirm zero identifying details remain before changing repository visibility.
- Continue dogfooding R-0001 (`strop scan && strop findings && strop report`) across future sessions until it reaches 5 exposed sessions, and gather external launch numbers from other repos.
