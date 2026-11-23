import type { Session } from '../adapters/types.js';
import type { Finding } from './finding.js';

/** Inputs every detector receives. Git context and config are added in M2 and M3. */
export interface DetectInput {
  session: Session;
}

export interface Detector {
  name: string;
  detect(input: DetectInput): Finding[];
}
