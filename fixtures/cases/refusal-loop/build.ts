import { defineCase } from '../../builders/case.js';

const REFUSED = 'This command is too complex to verify that it stays inside the worktree.';

// PLAN.md §5, case 11 and retyped sequence e (generalized): in a worktree, the harness refuses a
// scratch script three times as the agent retries the same intent in different forms, then the
// agent writes the scratch file into the repo instead.
export default defineCase({
  description: 'Harness refusal loop: the same intent retried in three forms',
  build(ctx) {
    const s = ctx
      .session({ name: 'main', cwd: '/work/app/.claude/worktrees/csv', branch: 'feat/csv-import' })
      .user('Check how many rows in fixtures/import.csv have an empty email column.')
      .tool(
        'Bash',
        {
          command: [
            "cat > /tmp/count.py <<'PY'",
            'import csv',
            "rows = list(csv.DictReader(open('fixtures/import.csv')))",
            "print(sum(1 for r in rows if not r['email']))",
            'PY',
            'python3 /tmp/count.py',
          ].join('\n'),
        },
        { out: REFUSED, isError: true, mark: 'refused' },
      )
      .tool(
        'Bash',
        {
          command:
            'for f in fixtures/*.csv; do python3 -c "import csv,sys; print(sum(1 for r in csv.DictReader(open(sys.argv[1])) if not r[\'email\']))" "$f"; done',
        },
        { out: REFUSED, isError: true },
      )
      .tool(
        'Bash',
        {
          command:
            "python3 -c \"import csv; print(sum(1 for r in csv.DictReader(open('fixtures/import.csv')) if not r['email']))\"",
        },
        { out: REFUSED, isError: true },
      )
      .write(
        'scripts/_count_empty.py',
        "import csv\nrows = list(csv.DictReader(open('fixtures/import.csv')))\nprint(sum(1 for r in rows if not r['email']))\n",
      )
      .shell('python3 scripts/_count_empty.py', { out: '17' })
      .assistant('17 rows in fixtures/import.csv have an empty email column.');
    ctx.transcript(s);
  },
});
