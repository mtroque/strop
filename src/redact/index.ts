/**
 * Redaction (PLAN.md §2, Privacy). Runs in the adapter, before anything is stored or shown:
 * built-in patterns for key and token shapes, a high-entropy fallback, home directories
 * shortened to ~, and patterns from the user's config.
 */

export interface RedactPattern {
  name: string;
  /** Must have the g flag. */
  regex: RegExp;
  /** Keep the first capture group (e.g. "API_KEY=") and redact only the rest of the match. */
  keepPrefix?: boolean;
}

export interface RedactOptions {
  /** The current user's home directory, replaced by ~. */
  home?: string;
  /** Extra patterns from strop.config.yaml. */
  patterns?: RedactPattern[];
  /** Turn off the high-entropy fallback (built-in patterns still apply). */
  entropy?: boolean;
}

export type Redact = (s: string) => string;

const mark = (name: string) => `[REDACTED:${name}]`;

/** Secret-shaped names for KEY=value lines; ordinary variables like PATH= are left alone. */
const SECRET_NAME = String.raw`(?:[A-Z0-9]+_)*(?:KEY|TOKEN|SECRET|PASSWORD|PASSWD|PWD|CREDENTIALS?|AUTH|COOKIE|SESSION|PAT)(?:_[A-Z0-9]+)*`;

export const BUILTIN_PATTERNS: readonly RedactPattern[] = [
  {
    name: 'private-key',
    regex:
      /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|$)/g,
  },
  { name: 'anthropic-key', regex: /\bsk-ant-[A-Za-z0-9_-]{16,}/g },
  { name: 'api-key', regex: /\bsk-(?:proj-|live-|test-)?[A-Za-z0-9_-]{20,}/g },
  { name: 'github-token', regex: /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})/g },
  { name: 'aws-access-key', regex: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g },
  {
    name: 'aws-secret-key',
    regex: /(aws_secret_access_key\s*[=:]\s*["']?)[A-Za-z0-9/+=]{40}/gi,
    keepPrefix: true,
  },
  { name: 'jwt', regex: /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g },
  {
    name: 'env-secret',
    // NAME=value as in env files and shell assignments, where NAME is upper case with a
    // secret-shaped segment (API_KEY, GITHUB_TOKEN, DB_PASSWORD). Keeps the name; a $VAR
    // reference is not a secret and is left alone.
    regex: new RegExp(
      String.raw`(?<![A-Za-z0-9_])(${SECRET_NAME}=)(?!\[REDACTED|\$)("[^"\n]*"|'[^'\n]*'|[^\s"'\n]+)`,
      'g',
    ),
    keepPrefix: true,
  },
];

/** Shannon entropy in bits per character. */
export function entropy(s: string): number {
  const counts = new Map<string, number>();
  for (const ch of s) counts.set(ch, (counts.get(ch) ?? 0) + 1);
  let h = 0;
  for (const n of counts.values()) {
    const p = n / s.length;
    h -= p * Math.log2(p);
  }
  return h;
}

/**
 * A long token that looks random: at least 32 characters, mixed case and digits, and high entropy.
 * Hex strings (commit SHAs, hashes) and UUIDs stay below the threshold, so they survive.
 */
export function looksLikeSecret(token: string): boolean {
  return (
    token.length >= 32 &&
    /[a-z]/.test(token) &&
    /[A-Z]/.test(token) &&
    /[0-9]/.test(token) &&
    entropy(token) >= 4.3
  );
}

const TOKEN = /[A-Za-z0-9+_=-]{32,}/g;

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function createRedactor(opts: RedactOptions = {}): Redact {
  const patterns = [...BUILTIN_PATTERNS, ...(opts.patterns ?? [])];
  const useEntropy = opts.entropy ?? true;
  const home = opts.home?.replace(/\/+$/, '');
  const homeRe =
    home !== undefined && home.length > 1
      ? new RegExp(`${escapeRegExp(home)}(?=/|\\b|$)`, 'g')
      : undefined;
  // Other users' home directories (transcripts copied from another machine or CI).
  const otherHomes = /(?<![\w.~-])\/(?:home|Users)\/[A-Za-z0-9._-]+(?=\/|\b|$)/g;

  return (input: string): string => {
    let s = input;
    for (const p of patterns) {
      s = s.replace(p.regex, (_match: string, prefix: unknown) =>
        p.keepPrefix === true && typeof prefix === 'string' ? prefix + mark(p.name) : mark(p.name),
      );
    }
    if (useEntropy) {
      s = s.replace(TOKEN, (t) => (looksLikeSecret(t) ? mark('high-entropy') : t));
    }
    if (homeRe !== undefined) s = s.replace(homeRe, '~');
    s = s.replace(otherHomes, '~');
    return s;
  };
}

/** Applies a redactor to every string inside a JSON-like value. */
export function redactDeep(value: unknown, redact: Redact): unknown {
  if (typeof value === 'string') return redact(value);
  if (Array.isArray(value)) return value.map((v) => redactDeep(v, redact));
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([k, v]) => [k, redactDeep(v, redact)]),
    );
  }
  return value;
}
