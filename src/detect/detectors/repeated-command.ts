import type { Event } from '../../adapters/types.js';
import { evidence, finding, shellCommand, short } from '../make.js';
import { normalizeCommand } from '../shell.js';
import type { Detected, Detector } from '../types.js';

/**
 * The same shell command run N or more times in a session (PLAN.md §2). A weak signal in the
 * audits, so it is reported at low severity.
 */
export const repeatedCommand: Detector = {
  name: 'repeated-command',
  detect({ session, calls, config }) {
    const groups = new Map<string, Event[]>();
    for (const c of calls) {
      const cmd = shellCommand(c);
      if (cmd === undefined) continue;
      const key = normalizeCommand(cmd);
      const list = groups.get(key) ?? [];
      list.push(c.call);
      groups.set(key, list);
    }
    const out: Detected[] = [];
    for (const [cmd, events] of groups) {
      if (events.length < config.repeatedCommandMin) continue;
      const seqs = events.map((e) => `#${e.seq}`);
      out.push(
        finding({
          detector: 'repeated-command',
          class: 'repetition',
          severity: 'low',
          session,
          summary: `ran ${events.length} times (${seqs.slice(0, 6).join(', ')}${seqs.length > 6 ? ', …' : ''}): ${short(cmd)}`,
          evidence: events.slice(0, 3).map((e) => evidence(e)),
        }),
      );
    }
    return out;
  },
};
