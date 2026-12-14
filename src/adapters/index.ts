import { antigravityAdapter } from './antigravity/index.js';
import { claudeCodeAdapter } from './claude-code/index.js';
import type { Adapter } from './types.js';

/** Registered adapters, tried in order. */
export const adapters: readonly Adapter[] = [claudeCodeAdapter, antigravityAdapter];
