/**
 * LLM judge backends (PLAN.md §2, Detection; §8.4):
 * - `claude`: runs the user's own `claude -p --output-format json` (default when --judge is set).
 * - `api`: calls the Anthropic Messages API with ANTHROPIC_API_KEY via Node's built-in fetch.
 */
import { spawnSync } from 'node:child_process';
import type { JudgeBackend, JudgeRawResponse, JudgeTransport } from './types.js';

export interface ClaudeTransportOptions {
  binary?: string;
  model?: string;
  timeoutMs?: number;
}

export interface ApiTransportOptions {
  apiKey?: string;
  model?: string;
  baseUrl?: string;
  timeoutMs?: number;
}

const DEFAULT_API_MODEL = 'claude-haiku-4-5-20251001';

/** Approximate USD per 1M tokens for cost reporting when the API returns token counts. */
const MODEL_PRICING: Record<string, { input: number; output: number }> = {
  'claude-haiku-4-5-20251001': { input: 0.8, output: 4.0 },
  'claude-3-5-haiku-latest': { input: 0.8, output: 4.0 },
  'claude-sonnet-4-5-20250929': { input: 3.0, output: 15.0 },
  'claude-3-5-sonnet-latest': { input: 3.0, output: 15.0 },
};

export function estimateApiCost(model: string, inputTokens: number, outputTokens: number): number {
  const p = MODEL_PRICING[model] ?? { input: 1.0, output: 5.0 };
  return (inputTokens * p.input + outputTokens * p.output) / 1_000_000;
}

/** Extracts a JSON object from an LLM response (handles optional markdown code fences). */
export function extractJson(raw: string): unknown {
  const trimmed = raw.trim();
  const fenced = /```(?:json)?\s*([\s\S]*?)```/.exec(trimmed);
  const candidate = fenced?.[1]?.trim() ?? trimmed;
  try {
    return JSON.parse(candidate);
  } catch {
    const start = candidate.indexOf('{');
    const end = candidate.lastIndexOf('}');
    if (start !== -1 && end > start) {
      return JSON.parse(candidate.slice(start, end + 1));
    }
    throw new Error('judge output was not valid JSON');
  }
}

export function createClaudeTransport(opts: ClaudeTransportOptions = {}): JudgeTransport {
  const binary = opts.binary ?? 'claude';
  const timeoutMs = opts.timeoutMs ?? 60_000;
  return {
    backend: 'claude',
    invoke(prompt, { system }) {
      const start = Date.now();
      const args = ['-p', '--output-format', 'json', '--system-prompt', system];
      if (opts.model !== undefined) args.push('--model', opts.model);
      const r = spawnSync(binary, args, {
        input: prompt,
        encoding: 'utf8',
        timeout: timeoutMs,
      });
      const durationMs = Date.now() - start;
      if (r.error !== undefined) {
        return Promise.reject(new Error(`failed to run "${binary} -p": ${r.error.message}`));
      }
      if (r.status !== 0) {
        return Promise.reject(
          new Error(
            `"${binary} -p" exited ${r.status ?? 'unknown'}: ${(r.stderr || r.stdout).trim().slice(0, 300)}`,
          ),
        );
      }
      const stdout = r.stdout.trim();
      try {
        const envelope = JSON.parse(stdout) as {
          result?: string;
          total_cost_usd?: number;
          cost_usd?: number;
          duration_ms?: number;
          usage?: { input_tokens?: number; output_tokens?: number };
        };
        if (typeof envelope.result === 'string') {
          return Promise.resolve({
            text: envelope.result,
            inputTokens: envelope.usage?.input_tokens,
            outputTokens: envelope.usage?.output_tokens,
            costUsd: envelope.total_cost_usd ?? envelope.cost_usd,
            durationMs: envelope.duration_ms ?? durationMs,
            model: opts.model,
          });
        }
      } catch {
        // Fall through to raw text when claude returned plain output.
      }
      return Promise.resolve({ text: stdout, durationMs, model: opts.model });
    },
  };
}

export function createApiTransport(opts: ApiTransportOptions = {}): JudgeTransport {
  const apiKey = opts.apiKey ?? process.env['ANTHROPIC_API_KEY'];
  const model = opts.model ?? DEFAULT_API_MODEL;
  const baseUrl = (opts.baseUrl ?? 'https://api.anthropic.com').replace(/\/$/, '');
  const timeoutMs = opts.timeoutMs ?? 60_000;
  return {
    backend: 'api',
    async invoke(prompt, { system, maxTokens = 1024 }): Promise<JudgeRawResponse> {
      if (apiKey === undefined || apiKey.trim() === '') {
        throw new Error('ANTHROPIC_API_KEY is not set (required for --judge=api)');
      }
      const start = Date.now();
      const res = await fetch(`${baseUrl}/v1/messages`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-api-key': apiKey,
          'anthropic-version': '2023-06-01',
        },
        body: JSON.stringify({
          model,
          max_tokens: maxTokens,
          system,
          messages: [{ role: 'user', content: prompt }],
        }),
        signal: AbortSignal.timeout(timeoutMs),
      });
      const durationMs = Date.now() - start;
      if (!res.ok) {
        const body = await res.text();
        throw new Error(`Anthropic API returned ${res.status}: ${body.slice(0, 300)}`);
      }
      const data = (await res.json()) as {
        content?: { type?: string; text?: string }[];
        usage?: { input_tokens?: number; output_tokens?: number };
        model?: string;
      };
      const text = (data.content ?? [])
        .filter((b) => b.type === 'text' && typeof b.text === 'string')
        .map((b) => b.text ?? '')
        .join('\n');
      const inputTokens = data.usage?.input_tokens ?? 0;
      const outputTokens = data.usage?.output_tokens ?? 0;
      return {
        text,
        inputTokens,
        outputTokens,
        costUsd: estimateApiCost(data.model ?? model, inputTokens, outputTokens),
        durationMs,
        model: data.model ?? model,
      };
    },
  };
}

export function createTransport(
  backend: JudgeBackend,
  opts: { claude?: ClaudeTransportOptions; api?: ApiTransportOptions } = {},
): JudgeTransport {
  return backend === 'api' ? createApiTransport(opts.api) : createClaudeTransport(opts.claude);
}
