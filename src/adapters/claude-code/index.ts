import { closeSync, openSync, readSync } from 'node:fs';
import type { Adapter } from '../types.js';
import { HARNESS_VERSION } from './harness.js';
import { isClaudeCodeRecord, parseClaudeCode, ADAPTER } from './parse.js';

/** Reads the first complete lines of a file to sniff its format. */
function headLines(file: string, bytes = 64 * 1024): string[] {
  const fd = openSync(file, 'r');
  try {
    const buf = Buffer.alloc(bytes);
    const n = readSync(fd, buf, 0, bytes, 0);
    const lines = buf.subarray(0, n).toString('utf8').split('\n');
    if (n === bytes) lines.pop(); // the last line may be cut off
    return lines.filter((l) => l.trim() !== '');
  } finally {
    closeSync(fd);
  }
}

export const claudeCodeAdapter: Adapter = {
  name: ADAPTER,
  harnessVersion: HARNESS_VERSION,
  accepts(file) {
    if (!file.endsWith('.jsonl')) return false;
    for (const line of headLines(file).slice(0, 20)) {
      try {
        const rec: unknown = JSON.parse(line);
        if (typeof rec === 'object' && rec !== null && !Array.isArray(rec)) {
          if (isClaudeCodeRecord(rec as Record<string, unknown>)) return true;
        }
      } catch {
        // An unreadable line says nothing about the format; keep looking.
      }
    }
    return false;
  },
  parse(file, opts) {
    return parseClaudeCode(file, opts);
  },
};
