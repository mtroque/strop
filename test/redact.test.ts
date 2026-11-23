import { describe, expect, it } from 'vitest';
import { createRedactor, entropy, looksLikeSecret, redactDeep } from '../src/redact/index.js';

const r = createRedactor({ home: '/home/alice' });

describe('redaction', () => {
  it.each([
    ['anthropic-key', 'key sk-ant-api03-AbCdEf0123456789_xyzXYZ done'],
    ['api-key', 'OPENAI sk-proj-AbCdEf0123456789xyzXYZ00 done'],
    ['github-token', 'token ghp_AbCdEf0123456789AbCdEf0123456789abcd done'],
    ['github-token', 'pat github_pat_11ABCDEFG0123456789_abcdefghijklmnop done'],
    ['aws-access-key', 'id AKIAIOSFODNN7EXAMPLE done'],
    [
      'jwt',
      'auth eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U done',
    ],
  ])('redacts %s', (name, input) => {
    const out = r(input);
    expect(out).toContain(`[REDACTED:${name}]`);
    expect(out).toMatch(/done$/);
  });

  it('redacts a private key block', () => {
    const key =
      '-----BEGIN OPENSSH PRIVATE KEY-----\nb3BlbnNzaC1rZXktdjEAAAAA\n-----END OPENSSH PRIVATE KEY-----';
    expect(r(`before\n${key}\nafter`)).toBe('before\n[REDACTED:private-key]\nafter');
  });

  it('keeps the name of an aws secret key and drops the value', () => {
    expect(r('aws_secret_access_key = wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY')).toBe(
      'aws_secret_access_key = [REDACTED:aws-secret-key]',
    );
  });

  it('redacts env-file lines with secret-shaped names, keeping the name', () => {
    expect(r('API_KEY=abc123\nDB_PASSWORD="hunter2"\nexport GITHUB_TOKEN=xyz')).toBe(
      'API_KEY=[REDACTED:env-secret]\nDB_PASSWORD=[REDACTED:env-secret]\nexport GITHUB_TOKEN=[REDACTED:env-secret]',
    );
  });

  it('redacts exported and quoted values', () => {
    expect(r('export API_KEY=abc123')).toBe('export API_KEY=[REDACTED:env-secret]');
    expect(r('API_KEY="sk-abcdefghijklmnopqrstuvwx"')).toBe('API_KEY=[REDACTED:env-secret]');
    expect(r('API_KEY="short value"')).toBe('API_KEY=[REDACTED:env-secret]');
    expect(r("API_KEY='sk-abcdefghijklmnopqrstuvwx'")).toBe('API_KEY=[REDACTED:env-secret]');
    expect(r("export API_KEY='two words' && run")).toBe(
      'export API_KEY=[REDACTED:env-secret] && run',
    );
    for (const s of [
      'export API_KEY=abc123',
      'API_KEY="sk-abcdefghijklmnopqrstuvwx"',
      "API_KEY='sk-abcdefghijklmnopqrstuvwx'",
    ]) {
      expect(r(s)).not.toMatch(/abc123|sk-abc/);
    }
  });

  it('redacts secret-named keys in JSON and YAML', () => {
    expect(r('{"API_KEY": "abc123", "accessToken":"t0k", "name": "app"}')).toBe(
      '{"API_KEY": [REDACTED:json-secret], "accessToken":[REDACTED:json-secret], "name": "app"}',
    );
    expect(r('db:\n  password: hunter2\n  host: localhost\n- api_key: abc')).toBe(
      'db:\n  password: [REDACTED:yaml-secret]\n  host: localhost\n- api_key: [REDACTED:yaml-secret]',
    );
    for (const s of [
      '{"author": "Ada", "keywords": "x", "primaryKey": "id"}',
      'token: $GH_TOKEN',
      'auth:\n  provider: github',
    ]) {
      expect(r(s)).toBe(s);
    }
  });

  it('leaves ordinary assignments, $VAR references and code alone', () => {
    for (const s of [
      'PATH=/tmp/pnpm-bin:$PATH pnpm test',
      'HUSKY=0 git commit -m x',
      'GITHUB_TOKEN=$GH_TOKEN gh pr list',
      'const TOKEN = /[A-Za-z]+/g;',
      '{ GIT_AUTHOR_DATE: date }',
      'const DEFAULT_AUTHOR = { name: "x" };',
    ]) {
      expect(r(s)).toBe(s);
    }
  });

  it('redacts high-entropy tokens but keeps SHAs and UUIDs', () => {
    const sha = 'f814dd4e73e234ea53735ba5fea403d8c90885bb';
    const uuid = '3b1f6c2e-8d4a-4f1b-9c3e-2a7d5e6f8b90';
    const secret = 'Zq8xK2mP9vL4nR7tY3wB6cF1hJ5gD0sA';
    expect(r(`${sha} ${uuid}`)).toBe(`${sha} ${uuid}`);
    expect(r(`x ${secret} y`)).toBe('x [REDACTED:high-entropy] y');
    expect(looksLikeSecret('a'.repeat(40))).toBe(false);
    expect(entropy('abab')).toBe(1);
  });

  it('can turn the entropy fallback off', () => {
    const secret = 'Zq8xK2mP9vL4nR7tY3wB6cF1hJ5gD0sA';
    expect(createRedactor({ entropy: false })(secret)).toBe(secret);
  });

  it('shortens home directories, including other users', () => {
    expect(r('/home/alice/work/app and /home/alicex/y')).toBe('~/work/app and ~/y');
    expect(r('cat /Users/bob/.zshrc')).toBe('cat ~/.zshrc');
    expect(r('/work/app/home/x')).toBe('/work/app/home/x');
  });

  it('applies patterns from the config', () => {
    const custom = createRedactor({ patterns: [{ name: 'ticket', regex: /ACME-\d+/g }] });
    expect(custom('see ACME-1234')).toBe('see [REDACTED:ticket]');
  });

  it('redacts every string in a nested value', () => {
    expect(redactDeep({ command: 'API_KEY=x run', list: ['/home/alice/a', 3] }, r)).toEqual({
      command: 'API_KEY=[REDACTED:env-secret] run',
      list: ['~/a', 3],
    });
  });
});
