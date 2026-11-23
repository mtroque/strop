/** .strop/links.json: the scan's session-to-commit links, read by `strop findings`. Not committed. */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import type { LinkedCommit } from './link.js';

const Merge = z.object({
  how: z.enum(['ancestor', 'patch-id', 'squash-patch-id', 'pr']),
  sha: z.string(),
  pr: z.number().optional(),
});

const Linked = z.object({
  sha: z.string(),
  subject: z.string(),
  authorName: z.string(),
  authorEmail: z.string(),
  date: z.string(),
  method: z.enum(['trailer', 'pr-body', 'sha-in-output', 'branch-window']),
  merged: Merge.nullable(),
  files: z.array(z.string()),
});

export const Links = z.object({
  repo: z.string(),
  defaultBranch: z.string(),
  gh: z.string(),
  sessions: z.record(z.string(), z.array(Linked)),
});
export type Links = z.infer<typeof Links>;

export function linksFile(dataDir: string): string {
  return join(dataDir, 'links.json');
}

export function writeLinks(dataDir: string, links: Links): void {
  writeFileSync(linksFile(dataDir), JSON.stringify(links, null, 2) + '\n');
}

export function readLinks(dataDir: string): Links | undefined {
  const file = linksFile(dataDir);
  if (!existsSync(file)) return undefined;
  return Links.parse(JSON.parse(readFileSync(file, 'utf8')));
}

export function toLinksRecord(map: Map<string, LinkedCommit[]>): Record<string, LinkedCommit[]> {
  return Object.fromEntries(map);
}
