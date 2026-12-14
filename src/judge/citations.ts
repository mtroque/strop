/**
 * Citation validation for LLM judge output (PLAN.md §2, Citation rule).
 * Every claim must cite session#seq events or commits that exist, and any quoted text must match
 * the redacted source. Findings whose citations fail validation are dropped and counted.
 */
import type { Session } from '../adapters/types.js';
import { eventText } from '../detect/make.js';
import type { Links } from '../git/store.js';
import type { Citation } from './types.js';

export interface EventIndex {
  /** Maps "<session>#<seq>" -> redacted event text. */
  events: Map<string, string>;
  /** Full commit SHAs known from git links. */
  commits: Set<string>;
}

export function buildEventIndex(sessions: readonly Session[], links?: Links): EventIndex {
  const events = new Map<string, string>();
  for (const s of sessions) {
    for (const e of s.events) {
      events.set(`${e.session}#${e.seq}`, eventText(e));
    }
  }
  const commits = new Set<string>();
  if (links !== undefined) {
    for (const list of Object.values(links.sessions)) {
      for (const c of list) commits.add(c.sha.toLowerCase());
    }
  }
  return { events, commits };
}

function norm(s: string): string {
  return s.replace(/\s+/g, ' ').trim().toLowerCase();
}

function hasCommit(commits: ReadonlySet<string>, ref: string): boolean {
  const lower = ref.trim().toLowerCase();
  if (lower.length < 7) return false;
  if (commits.has(lower)) return true;
  for (const sha of commits) {
    if (sha.startsWith(lower)) return true;
  }
  return false;
}

export interface CitationValidation {
  valid: boolean;
  errors: string[];
}

/** Validates every citation against the indexed redacted events and linked commits. */
export function validateCitations(
  citations: readonly Citation[],
  index: EventIndex,
): CitationValidation {
  const errors: string[] = [];
  if (citations.length === 0) {
    return { valid: false, errors: ['no citations provided'] };
  }
  for (const c of citations) {
    if (c.event !== undefined) {
      const source = index.events.get(c.event);
      if (source === undefined) {
        errors.push(`unknown event "${c.event}"`);
        continue;
      }
      const q = norm(c.quote);
      if (q === '' || !norm(source).includes(q)) {
        errors.push(`quote not found in ${c.event}`);
      }
    } else if (c.commit !== undefined) {
      if (!hasCommit(index.commits, c.commit)) {
        errors.push(`unknown commit "${c.commit}"`);
      }
    } else {
      errors.push('citation has neither event nor commit');
    }
  }
  return { valid: errors.length === 0, errors };
}
