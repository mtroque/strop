---
description: Audit recent coding-agent sessions with Strop, show findings and rule states, and suggest fixes
argument-hint: "[--judge | --report | --min-severity high|medium|low]"
allowed-tools: Bash(strop *), Bash(npx strop *), Bash(node *dist/cli.js *)
---

Run Strop on the current project to audit recent sessions and check existing rules:

1. Run `strop scan` to ingest any new session transcripts and link commits.
2. Run `strop findings $ARGUMENTS` to list workarounds (weakened tests, skipped hooks, masked failures, undisclosed workarounds, false done claims) and repeated-correction candidates.
3. If `.strop/rules/` has any rules, run `strop report --no-write` to show rule states (`holding`, `recurring`, `bypassed`, `active`, `unwired`).
4. Summarize the findings and rule states concisely for the user:
   - Call out any `high` severity findings, `bypassed` rules, or `recurring` rules first.
   - For actionable finding clusters, suggest `strop propose <detector>` (never run `strop apply`, `strop retire`, or weaken any rule without explicit human approval at a terminal).
