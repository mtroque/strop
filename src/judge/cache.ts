/**
 * Evidence-hash cache for LLM judge results (HANDOFF.md, M6 guardrails).
 * Keyed by task + backend + prompt version + evidence hash so reruns are deterministic.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { sha256 } from '../detect/make.js';
import type { JudgeBackend } from './types.js';

export const PROMPT_VERSION = 'v1';

export interface CacheEntry {
  key: string;
  task: string;
  backend: JudgeBackend;
  evidenceHash: string;
  storedAt: string;
  value: unknown;
}

interface CacheFile {
  version: 1;
  entries: Record<string, CacheEntry>;
}

export class JudgeCache {
  readonly file: string | undefined;
  private entries: Record<string, CacheEntry>;
  private dirty = false;

  constructor(dataDir?: string) {
    this.file = dataDir !== undefined ? join(dataDir, 'judge-cache.json') : undefined;
    this.entries = {};
    if (this.file !== undefined && existsSync(this.file)) {
      try {
        const parsed = JSON.parse(readFileSync(this.file, 'utf8')) as Partial<CacheFile>;
        if (parsed.version === 1 && parsed.entries !== undefined) {
          this.entries = parsed.entries;
        }
      } catch {
        this.entries = {};
      }
    }
  }

  static keyFor(task: string, backend: JudgeBackend, evidenceHash: string): string {
    return sha256(`${task}\n${backend}\n${PROMPT_VERSION}\n${evidenceHash}`);
  }

  get(task: string, backend: JudgeBackend, evidenceHash: string): unknown {
    const k = JudgeCache.keyFor(task, backend, evidenceHash);
    return this.entries[k]?.value;
  }

  set(task: string, backend: JudgeBackend, evidenceHash: string, value: unknown): void {
    const key = JudgeCache.keyFor(task, backend, evidenceHash);
    this.entries[key] = {
      key,
      task,
      backend,
      evidenceHash,
      storedAt: new Date().toISOString(),
      value,
    };
    this.dirty = true;
  }

  flush(): void {
    if (!this.dirty || this.file === undefined) return;
    mkdirSync(dirname(this.file), { recursive: true });
    const data: CacheFile = { version: 1, entries: this.entries };
    writeFileSync(this.file, JSON.stringify(data, null, 2) + '\n', 'utf8');
    this.dirty = false;
  }
}
