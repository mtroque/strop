import type { Event, Session } from '../adapters/types.js';
import type { LinkedCommit } from '../git/link.js';
import type { Repo } from '../git/repo.js';
import type { CheckRule } from './checks.js';
import { isDefaultPlanningDoc } from './checklist.js';
import type { Finding } from './finding.js';

/** A user-defined error category from strop.config.yaml. */
export interface CategoryRule {
  name: string;
  regex: RegExp;
}

export interface DetectConfig {
  /** Error categories tried before the built-in ones. */
  categories: CategoryRule[];
  /** Tool calls after a "not found" within which an improvised use counts. */
  missingToolWindow: number;
  /** Times the same command must run in a session to be reported. */
  repeatedCommandMin: number;
  /** The project's default branch. */
  defaultBranch: string;
  /** Check commands tried before the built-in ones (done-claim, masked-failure). */
  checks: CheckRule[];
  /** Commits after a session's commit within which a fix by someone else counts (merged-gap). */
  fixWindow: number;
  /** Repo paths the diff-based checks skip (config `exclude`). */
  exclude: (path: string) => boolean;
  /** Repo paths treated as planning docs for checklist detectors (config `detect.checklists`). */
  isPlanningDoc: (path: string) => boolean;
}

export const DEFAULT_DETECT_CONFIG: DetectConfig = {
  categories: [],
  missingToolWindow: 10,
  repeatedCommandMin: 3,
  defaultBranch: 'main',
  checks: [],
  fixWindow: 5,
  exclude: () => false,
  isPlanningDoc: isDefaultPlanningDoc,
};

/** Git facts about one session: its repo and the commits linked to it. */
export interface SessionGit {
  repo: Repo;
  defaultBranch: string;
  commits: LinkedCommit[];
}

/** A finding as a detector produces it, before it is stored. */
export interface Detected extends Finding {
  /**
   * Patterns that, found in the final assistant message, count as disclosing this finding.
   * Only workaround findings carry them; they are used by `undisclosed` and not stored.
   */
  disclosure?: RegExp[];
}

export interface DetectContext {
  session: Session;
  config: DetectConfig;
  /** Findings from the detectors that ran earlier on this session. */
  prior: readonly Detected[];
  /** Tool calls with their results, in order. */
  calls: readonly ToolCall[];
  /** The session's repo and linked commits, when a repo was given. */
  git?: SessionGit | undefined;
}

export interface ToolCall {
  call: Event;
  result?: Event;
}

export interface Detector {
  name: string;
  detect(ctx: DetectContext): Detected[];
}
