# AGENTS.md

Strop audits coding agents' session transcripts and git history to find undisclosed workarounds (weakened tests, skipped hooks, suppression comments, improvised fixes, false "done" claims) and repeated corrections. For each finding it proposes the strongest fix that fits, in order: environment, edit-time hook, lint rule, pre-commit or CI gate, and only then an instruction-file rule. It stores every rule with its evidence and measures whether the problem stopped.

- **Design:** `docs/PLAN.md` is the source of truth for formats, detectors, fixtures, and decisions (§8). Keep code and plan in sync.
- **Verification:** Keep `pnpm verify` green (typecheck, lint, unit tests, hook tests, build, eval) and commit as you go using conventional commits.
- **Fixtures and privacy:** Never add anything that identifies private projects to this repo (code, fixtures, docs, commit messages). Fixtures are synthetic, or retyped and generalized per `docs/PLAN.md` §5.

## Rules

<!-- strop:rule:R-0001 -->
- **Read check and commit output whole; never pipe it.** Enforced by edit-time hook `.claude/hooks/strop-R-0001.mjs` (rule R-0001), which explains itself when it fires.
