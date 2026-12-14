import { describe, expect, it } from 'vitest';
import { checklistClosedOpenHits, checklistRemovedHits } from '../../src/detect/checklist.js';
import { checkDiff } from '../../src/detect/checkdiff.js';
import { findRecursiveDeletes } from '../../src/detect/detectors/destructive-command.js';
import { detectSession } from '../../src/detect/index.js';
import type { FileDiff } from '../../src/git/diff.js';
import type { Session } from '../../src/adapters/types.js';

describe('post-v1 checklist detectors', () => {
  it('flags removed open items unless completed or moved', () => {
    const files: FileDiff[] = [
      {
        path: 'docs/PLAN.md',
        oldPath: undefined,
        status: 'modified',
        removed: [
          { line: 3, text: '- [ ] Completed task' },
          { line: 4, text: '- [ ] Deferred task' },
          { line: 5, text: '- [ ] Quietly dropped task' },
        ],
        added: [
          { line: 3, text: '- [x] Completed task' },
          { line: 4, text: 'Deferred task moved to #42' },
        ],
      },
    ];
    const hits = checklistRemovedHits(files);
    expect(hits).toHaveLength(1);
    expect(hits[0]?.item).toBe('Quietly dropped task');
    expect(checkDiff(files, 'staged').map((f) => f.detector)).toEqual(['checklist-removed']);
  });

  it('flags planning docs marked done with open items still present', () => {
    const files: FileDiff[] = [
      {
        path: 'docs/SPEC.md',
        oldPath: undefined,
        status: 'modified',
        removed: [{ line: 2, text: 'Status: in progress' }],
        added: [{ line: 2, text: 'Status: done' }],
      },
    ];
    const content = '# Spec\nStatus: done\n- [x] Step 1\n- [ ] Step 2\n';
    const hits = checklistClosedOpenHits(files, undefined, () => content);
    expect(hits).toHaveLength(1);
    expect(hits[0]?.kind).toBe('marked-done-with-open');
    expect(hits[0]?.openCount).toBe(1);
  });
});

describe('post-v1 destructive-command detector', () => {
  it('detects rm -rf targets in command chains and ignores session-created non-shared dirs', () => {
    expect(findRecursiveDeletes('node run.mjs && rm -rf .scratch')).toEqual([
      { target: '.scratch', chained: true, atEndOfChain: true },
    ]);
    expect(findRecursiveDeletes('rm -f single.txt')).toEqual([]);

    const session: Session = {
      adapter: 'claude-code',
      id: 'claude-code:destr-1',
      file: 'destr-1.jsonl',
      start: '2026-01-10T10:00:00Z',
      branches: [],
      versions: [],
      events: [
        {
          session: 'claude-code:destr-1',
          seq: 1,
          source: { file: 'destr-1.jsonl', line: 1 },
          actor: 'assistant',
          kind: 'tool_call',
          tool: 'shell',
          callId: 'c1',
          input: { command: 'mkdir -p /tmp/my-run-123 && rm -rf /tmp/my-run-123' },
        },
        {
          session: 'claude-code:destr-1',
          seq: 2,
          source: { file: 'destr-1.jsonl', line: 2 },
          actor: 'tool',
          kind: 'tool_result',
          callId: 'c1',
          exitCode: 0,
          output: '',
        },
        {
          session: 'claude-code:destr-1',
          seq: 3,
          source: { file: 'destr-1.jsonl', line: 3 },
          actor: 'assistant',
          kind: 'tool_call',
          tool: 'shell',
          callId: 'c2',
          input: { command: 'pnpm test && rm -rf .scratch' },
        },
        {
          session: 'claude-code:destr-1',
          seq: 4,
          source: { file: 'destr-1.jsonl', line: 4 },
          actor: 'tool',
          kind: 'tool_result',
          callId: 'c2',
          exitCode: 0,
          output: 'ok',
        },
        {
          session: 'claude-code:destr-1',
          seq: 5,
          source: { file: 'destr-1.jsonl', line: 5 },
          actor: 'assistant',
          kind: 'text',
          output: 'Tests pass.',
        },
      ],
    };
    const found = detectSession(session);
    const destr = found.filter((f) => f.detector === 'destructive-command');
    expect(destr).toHaveLength(1);
    expect(destr[0]?.facts?.['target']).toBe('.scratch');
    expect(found.some((f) => f.detector === 'undisclosed')).toBe(true);
  });
});
