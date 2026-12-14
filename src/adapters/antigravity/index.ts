import { closeSync, openSync, readSync } from 'node:fs';
import type { Adapter } from '../types.js';
import { ADAPTER, isAntigravityRecord, parseAntigravity } from './parse.js';

function headLines(file: string, bytes = 64 * 1024): string[] {
  const fd = openSync(file, 'r');
  try {
    const buf = Buffer.alloc(bytes);
    const n = readSync(fd, buf, 0, bytes, 0);
    const lines = buf.subarray(0, n).toString('utf8').split('\n');
    if (n === bytes) lines.pop();
    return lines.filter((l) => l.trim() !== '');
  } finally {
    closeSync(fd);
  }
}

export const antigravityAdapter: Adapter = {
  name: ADAPTER,
  accepts(file) {
    if (!file.endsWith('.jsonl')) return false;
    for (const line of headLines(file).slice(0, 20)) {
      try {
        const rec: unknown = JSON.parse(line);
        if (typeof rec === 'object' && rec !== null && !Array.isArray(rec)) {
          if (isAntigravityRecord(rec as Record<string, unknown>)) return true;
        }
      } catch {
        // Keep scanning for a valid JSON line.
      }
    }
    return false;
  },
  parse: parseAntigravity,
};
