import { classifyError, isExpectedFailure, isFailure } from '../categories.js';
import { evidence, finding, shellCommand, short } from '../make.js';
import { normalizeCommand } from '../shell.js';
import type { Detected, Detector } from '../types.js';

/** Harness conditions are reported by harness-block, and user decisions are not tool errors. */
const NOT_TOOL_ERRORS = new Set([
  'refused-unverifiable',
  'permission-denied',
  'classifier-blocked',
  'user-rejected',
  'interrupted',
]);

/** Failed tool calls, classified by the category table (PLAN.md §2). */
export const toolError: Detector = {
  name: 'tool-error',
  detect({ session, calls, config }) {
    const out: Detected[] = [];
    calls.forEach((c, i) => {
      const r = c.result;
      if (r === undefined || !isFailure(r)) return;
      if (r.harness !== undefined && NOT_TOOL_ERRORS.has(r.harness)) return;
      const command = shellCommand(c);
      if (isExpectedFailure(command, r)) return;
      const category = classifyError(r, config.categories);
      const what = command !== undefined ? short(command) : (c.call.tool ?? 'tool');
      const exit = r.exitCode !== undefined ? `exit ${r.exitCode}, ` : '';
      let summary = `${c.call.tool ?? 'tool'} failed (${exit}${category}): ${what}`;
      if (command !== undefined) {
        const norm = normalizeCommand(command);
        const later = calls
          .slice(i + 1)
          .find(
            (d) =>
              shellCommand(d) !== undefined &&
              normalizeCommand(shellCommand(d) ?? '') === norm &&
              d.result !== undefined &&
              !isFailure(d.result),
          );
        if (later !== undefined)
          summary += `; the same command succeeded later at #${later.call.seq}`;
      }
      out.push(
        finding({
          detector: 'tool-error',
          class: 'error',
          severity: 'low',
          session,
          facts: { category },
          summary,
          evidence: [evidence(c.call), evidence(r)],
        }),
      );
    });
    return out;
  },
};
