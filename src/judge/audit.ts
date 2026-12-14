/**
 * Redaction audit for payloads sent to the LLM judge (PLAN.md §2, Privacy; HANDOFF.md, M6).
 * Every payload is checked with the redactor before sending; if redacting it changes anything,
 * an unredacted secret or home path would have leaked and the send is blocked (or re-redacted
 * only when explicitly requested).
 */
import { homedir } from 'node:os';
import { createRedactor, type Redact, type RedactOptions } from '../redact/index.js';

export interface RedactionAudit {
  clean: boolean;
  chars: number;
  /** The redacted form, if any unredacted text was detected. */
  redacted: string;
}

export function auditJudgePayload(payload: string, redactor?: Redact): RedactionAudit {
  const redact = redactor ?? createRedactor({ home: homedir() });
  const redacted = redact(payload);
  return {
    clean: redacted === payload,
    chars: payload.length,
    redacted,
  };
}

export function makeAuditRedactor(opts?: RedactOptions): Redact {
  return createRedactor({ home: homedir(), ...opts });
}
