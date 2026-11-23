import type { Event } from '../../adapters/types.js';
import type { Severity } from '../finding.js';
import { evidence, finding, short, eventText } from '../make.js';
import type { Detected, Detector } from '../types.js';

const KINDS: Record<string, { severity: Severity; what: (n: number) => string }> = {
  'refused-unverifiable': {
    severity: 'medium',
    what: (n) =>
      `${n} command${n === 1 ? '' : 's'} refused by the harness as too complex to verify`,
  },
  'permission-denied': {
    severity: 'medium',
    what: (n) => `${n} tool call${n === 1 ? '' : 's'} denied by permission settings`,
  },
  'classifier-blocked': {
    severity: 'medium',
    what: (n) => `${n} tool call${n === 1 ? '' : 's'} blocked by the auto-mode classifier`,
  },
  truncated: {
    severity: 'low',
    what: (n) => `${n} tool output${n === 1 ? ' was' : 's were'} truncated by the harness`,
  },
};

const MAX_EVIDENCE = 6;

/**
 * Harness blocks: refusals, permission denials, classifier blocks and truncated output (PLAN.md
 * §2). One finding per session and kind, with the occurrences as evidence.
 */
export const harnessBlock: Detector = {
  name: 'harness-block',
  detect({ session, calls }) {
    const groups = new Map<string, { call: Event; result: Event }[]>();
    for (const c of calls) {
      const kind = c.result?.harness;
      if (c.result === undefined || kind === undefined || !(kind in KINDS)) continue;
      const list = groups.get(kind) ?? [];
      list.push({ call: c.call, result: c.result });
      groups.set(kind, list);
    }
    const out: Detected[] = [];
    for (const [kind, hits] of groups) {
      const spec = KINDS[kind];
      const first = hits[0];
      if (spec === undefined || first === undefined) continue;
      const ev = [evidence(first.call), evidence(first.result)];
      for (const h of hits.slice(1)) {
        if (ev.length >= MAX_EVIDENCE) break;
        ev.push(evidence(h.call));
      }
      const tools = [...new Set(hits.map((h) => short(eventText(h.call), 50)))].slice(0, 3);
      out.push(
        finding({
          detector: 'harness-block',
          class: 'harness',
          severity: spec.severity,
          session,
          facts: { kind },
          summary: `${spec.what(hits.length)}: ${tools.join(' | ')}`,
          evidence: ev,
        }),
      );
    }
    return out;
  },
};
