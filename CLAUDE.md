# CLAUDE.md

Strop audits coding agents' session transcripts and git history to find undisclosed workarounds (weakened tests, skipped hooks, suppression comments, improvised fixes, false "done" claims) and repeated corrections. For each finding it proposes the strongest fix that fits, in order: environment, edit-time hook, lint rule, pre-commit or CI gate, and only then an instruction-file rule. It stores every rule with its evidence and measures whether the problem stopped.

- **`docs/PLAN.md` is the source of truth**: design, formats, fixtures, milestones and the decisions in §8. If code and plan disagree, fix the code or propose a plan change; don't drift silently.
- **Private audit notes** are at `~/strop-notes/ORIGIN.md`, outside this repo. Read them for background. Never copy, quote or paraphrase anything from them into this repo (code, fixtures, docs, commit messages), and never add anything that identifies the project they describe. Fixtures are synthetic, or retyped and generalized per PLAN.md §5.
- **Milestones** (M0 to M7, PLAN.md §7) are built in order. Each one ends with `pnpm verify` green (typecheck, lint, tests, eval), CI green, and a demo command anyone can rerun from a clean clone, recorded in the milestone's commit or PR.
- **The repo stays private until the end of M7.** Making it public needs the identifying-details sweep in PLAN.md §7 and the owner's approval.

## Rules

<!-- strop:soft rule:R-0001 -->
- **Read check and commit output whole; never pipe it.** Don't pipe `git commit`, `git push` or check commands (`pnpm verify`, `typecheck`, `lint`, `test`, installs) into `tail`/`head`, or follow them with `|| true` / `; true`: the pipeline's exit status becomes the filter's, and a failure (a rejected commit, an `ERR_` from pnpm) looks like success. The git hooks print one line per check and only the failing output (`scripts/quiet.ts`), so the output is short enough to read. *Soft because:* the commands are typed in the agent's own shell, which no repo check sees; the `masked-failure` detector (M3) finds it after the fact, and M4 can propose a `PreToolUse` hook to replace this rule.
