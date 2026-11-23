import { readFileSync } from 'node:fs';
import { z } from 'zod';

const PackageJson = z.object({ name: z.string(), version: z.string() });

/** Reads name and version from package.json, which sits one level above both src/ and dist/. */
export function packageInfo(): z.infer<typeof PackageJson> {
  const raw = readFileSync(new URL('../package.json', import.meta.url), 'utf8');
  return PackageJson.parse(JSON.parse(raw));
}
