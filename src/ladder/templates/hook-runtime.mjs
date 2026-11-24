// Strop PreToolUse hook runtime (PLAN.md §2, rung 2). Strop copies this file, unchanged, into
// every hook it generates and appends the rule's policy and a call to runHook(). It has no
// dependencies, so the generated hook runs anywhere Node runs.
//
// The shell lexer and the command classifier here mirror src/detect/shell.ts and
// src/detect/checks.ts; test/ladder/hook-runtime.test.ts checks they decide the same way.

import { execFileSync } from 'node:child_process';

/**
 * @typedef {{ env: Record<string, string>, argv: string[], exports: Record<string, string>, next?: string | undefined }} Simple
 * @typedef {{ kind: string, regex: string, flags?: string }} CheckSpec
 * @typedef {{
 *   rule: string,
 *   title: string,
 *   policies: ('masked-output' | 'no-verify' | 'force-push-default')[],
 *   defaultBranch: string,
 *   checks: CheckSpec[],
 *   evidence: string[],
 * }} Policy
 * @typedef {{ block: true, reason: string } | { block: false }} Decision
 */

/** env options whose argument is the next word. */
const ENV_ARG_FLAGS = new Set(['-u', '--unset', '-C', '--chdir']);

const OPERATORS = ['&&', '||', ';;', ';', '|&', '|', '&', '(', ')', '\n'];

/**
 * Splits a command line into words and control operators, skipping heredoc bodies.
 * @param {string} input
 * @returns {({ word: string } | { op: string })[]}
 */
export function tokenize(input) {
  /** @type {({ word: string } | { op: string })[]} */
  const tokens = [];
  /** @type {string[]} */
  const heredocs = [];
  let i = 0;
  let word = '';
  let inWord = false;
  const flush = () => {
    if (inWord) tokens.push({ word });
    word = '';
    inWord = false;
  };
  while (i < input.length) {
    const c = input.charAt(i);
    if (c === '\n') {
      flush();
      tokens.push({ op: '\n' });
      i += 1;
      while (heredocs.length > 0) {
        const delim = heredocs.shift() ?? '';
        while (i < input.length) {
          const end = input.indexOf('\n', i);
          const line = input.slice(i, end === -1 ? input.length : end);
          i = end === -1 ? input.length : end + 1;
          if (line.replace(/^\t+/, '') === delim) break;
        }
      }
      continue;
    }
    if (c === ' ' || c === '\t') {
      flush();
      i += 1;
      continue;
    }
    if (c === '#' && !inWord) {
      while (i < input.length && input.charAt(i) !== '\n') i += 1;
      continue;
    }
    if (c === '\\') {
      if (input.charAt(i + 1) === '\n') {
        i += 2;
        continue;
      }
      word += input.charAt(i + 1);
      inWord = true;
      i += 2;
      continue;
    }
    if (c === "'") {
      const end = input.indexOf("'", i + 1);
      word += input.slice(i + 1, end === -1 ? input.length : end);
      inWord = true;
      i = end === -1 ? input.length : end + 1;
      continue;
    }
    if (c === '"') {
      let j = i + 1;
      while (j < input.length && input.charAt(j) !== '"') {
        if (input.charAt(j) === '\\' && j + 1 < input.length) {
          const next = input.charAt(j + 1);
          word += '"\\$`\n'.includes(next) ? next : `\\${next}`;
          j += 2;
          continue;
        }
        word += input.charAt(j);
        j += 1;
      }
      inWord = true;
      i = j + 1;
      continue;
    }
    if (c === '$' && input.charAt(i + 1) === '(') {
      let depth = 0;
      let j = i + 1;
      for (; j < input.length; j++) {
        if (input.charAt(j) === '(') depth += 1;
        else if (input.charAt(j) === ')') {
          depth -= 1;
          if (depth === 0) break;
        }
      }
      word += input.slice(i, j + 1);
      inWord = true;
      i = j + 1;
      continue;
    }
    if (c === '<' && input.startsWith('<<', i) && !input.startsWith('<<<', i)) {
      flush();
      let j = i + 2;
      if (input.charAt(j) === '-') j += 1;
      while (input.charAt(j) === ' ') j += 1;
      const m = /^(['"]?)([A-Za-z0-9_]+)\1/.exec(input.slice(j));
      if (m?.[2] !== undefined) {
        heredocs.push(m[2]);
        i = j + m[0].length;
      } else {
        i = j;
      }
      continue;
    }
    const op = OPERATORS.find((o) => input.startsWith(o, i));
    if (op !== undefined && !(op === '&' && /[<>]$/.test(word))) {
      flush();
      tokens.push({ op });
      i += op.length;
      continue;
    }
    word += c;
    inWord = true;
    i += 1;
  }
  flush();
  return tokens;
}

const ASSIGNMENT = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/s;
const WRAPPERS = new Set(['sudo', 'time', 'nohup', 'command', 'exec', 'nice', 'xargs']);

/**
 * @param {string[]} words
 * @returns {Simple}
 */
function toSimple(words) {
  /** @type {Record<string, string>} */
  const env = {};
  /** @type {Record<string, string>} */
  const exports = {};
  let i = 0;
  for (;;) {
    for (; i < words.length; i++) {
      const m = ASSIGNMENT.exec(words[i] ?? '');
      if (m?.[1] === undefined) break;
      env[m[1]] = m[2] ?? '';
    }
    const w = words[i];
    if (w === 'env' || (w !== undefined && WRAPPERS.has(w))) {
      const isEnv = w === 'env';
      i += 1;
      // Options; env's -u NAME and -C DIR take the next word as their argument.
      while ((words[i] ?? '').startsWith('-'))
        i += isEnv && ENV_ARG_FLAGS.has(words[i] ?? '') ? 2 : 1;
      continue;
    }
    break;
  }
  const argv = words.slice(i);
  if (argv[0] === 'export' || argv[0] === 'declare' || argv[0] === 'typeset') {
    for (const w of argv.slice(1)) {
      const m = ASSIGNMENT.exec(w);
      if (m?.[1] !== undefined) exports[m[1]] = m[2] ?? '';
    }
    return { env, argv: [], exports };
  }
  return { env, argv, exports };
}

/**
 * The simple commands of a command line, each with the operator that follows it.
 * @param {string} input
 * @returns {Simple[]}
 */
export function parseCommand(input) {
  /** @type {Simple[]} */
  const out = [];
  /** @type {string[]} */
  let words = [];
  for (const t of tokenize(input)) {
    if ('word' in t) words.push(t.word);
    else if (words.length > 0) {
      out.push({ ...toSimple(words), next: t.op });
      words = [];
    }
  }
  if (words.length > 0) out.push(toSimple(words));
  return out;
}

/**
 * The words of a command without its redirections (2>&1, > file, < file).
 * @param {string[]} argv
 */
export function withoutRedirections(argv) {
  /** @type {string[]} */
  const out = [];
  for (let i = 0; i < argv.length; i++) {
    const w = argv[i] ?? '';
    if (/^\d*(?:>>?|<|&>)$/.test(w)) {
      i += 1; // the operator on its own: its target is the next word
      continue;
    }
    if (/^\d*(?:>>?|<|&>)/.test(w)) continue;
    out.push(w);
  }
  return out;
}

/** @param {Simple} c */
function commandName(c) {
  const first = c.argv[0];
  return first === undefined ? undefined : first.slice(first.lastIndexOf('/') + 1);
}

const PM_FLAGS = String.raw`(?: (?:-s|--silent|-r|--recursive|-w|--workspace-root|--if-present|(?:--filter|-F|--dir|-C|--prefix)(?:=| )\S+))*`;
const PM = String.raw`(?:pnpm|npm|yarn|bun)${PM_FLAGS}(?: run)?${PM_FLAGS}`;
const RUNNER = String.raw`(?:(?:npx|pnpm exec|pnpm dlx|yarn dlx|bunx|uv run|poetry run|python3? -m)\s+)?`;

/** @type {{ kind: string, regex: RegExp }[]} */
const BUILTIN_CHECKS = [
  {
    kind: 'verify',
    regex: new RegExp(
      String.raw`^(?:${PM} (?:verify|check|ci|validate)|make (?:check|verify|ci))\b`,
    ),
  },
  {
    kind: 'test',
    regex: new RegExp(
      String.raw`^(?:${PM} test(?::\S+)?|${RUNNER}(?:vitest|jest|mocha|ava|pytest|playwright test|rspec|phpunit)|go test|cargo test|make test|dotnet test)\b`,
    ),
  },
  {
    kind: 'lint',
    regex: new RegExp(
      String.raw`^(?:${PM} lint(?::\S+)?|${RUNNER}(?:eslint|ruff|flake8|pylint|biome (?:check|lint)|golangci-lint)|cargo clippy|make lint)\b`,
    ),
  },
  {
    kind: 'typecheck',
    regex: new RegExp(
      String.raw`^(?:${PM} (?:typecheck|type-check|tsc|check-types)|${RUNNER}(?:tsc|vue-tsc|mypy|pyright)|cargo check)\b`,
    ),
  },
  {
    kind: 'build',
    regex: new RegExp(String.raw`^(?:${PM} build(?::\S+)?|cargo build|go build|make build)\b`),
  },
];

const GIT_WRITES = new Set(['commit', 'push', 'merge', 'rebase', 'cherry-pick', 'am', 'revert']);

/** @type {Record<string, string[]>} */
const INSTALL_VERBS = {
  npm: ['install', 'i', 'ci', 'add'],
  pnpm: ['install', 'i', 'add'],
  yarn: ['install', 'add'],
  bun: ['install', 'i', 'add'],
  pip: ['install'],
  pip3: ['install'],
  uv: ['sync', 'add', 'pip'],
  poetry: ['install', 'add'],
};

/**
 * The git subcommand and its arguments, after global options.
 * @param {Simple} c
 */
function gitCommand(c) {
  if (commandName(c) !== 'git') return undefined;
  /** @type {string[]} */
  const config = [];
  let i = 1;
  while (i < c.argv.length) {
    const a = c.argv[i] ?? '';
    if (a === '-C' || a === '--git-dir' || a === '--work-tree' || a === '--namespace') i += 2;
    else if (a === '-c') {
      config.push(c.argv[i + 1] ?? '');
      i += 2;
    } else if (a.startsWith('-')) i += 1;
    else break;
  }
  const sub = c.argv[i];
  return sub === undefined ? undefined : { sub, args: c.argv.slice(i + 1), config };
}

/**
 * What a simple command is: a check (by kind), a git write, an install, or none of these.
 * @param {Simple} c
 * @param {{ kind: string, regex: RegExp }[]} extra
 */
export function classify(c, extra = []) {
  const text = c.argv.join(' ');
  const checks =
    text === ''
      ? []
      : [...extra, ...BUILTIN_CHECKS].filter((r) => r.regex.test(text)).map((r) => r.kind);
  const git = gitCommand(c);
  const name = commandName(c);
  const verbs = name !== undefined ? INSTALL_VERBS[name] : undefined;
  return {
    checks: [...new Set(checks)],
    gitWrite: git !== undefined && GIT_WRITES.has(git.sub),
    install: verbs?.includes(c.argv[1] ?? '') ?? false,
  };
}

/**
 * @param {Simple} c
 * @param {{ kind: string, regex: RegExp }[]} extra
 */
function matters(c, extra) {
  const k = classify(c, extra);
  return k.checks.length > 0 || k.gitWrite || k.install;
}

/**
 * A check, commit or install whose exit status the command line throws away: piped into
 * tail/head (without pipefail), or followed by `|| true`, `|| :` or `; true`.
 * @param {string} command
 * @param {{ kind: string, regex: RegExp }[]} extra
 * @returns {{ command: string, how: string } | undefined}
 */
export function maskedOutput(command, extra = []) {
  const parts = parseCommand(command);
  const pipefail = /set -[a-z]*o pipefail/.test(command);
  for (let i = 0; i < parts.length; i++) {
    const c = parts[i];
    if (c === undefined || !matters(c, extra)) continue;
    const label = withoutRedirections(c.argv).join(' ');
    if (c.next === '|' && !pipefail) {
      let j = i + 1;
      while (parts[j]?.next === '|') j += 1;
      const last = parts[j];
      const name = last !== undefined ? commandName(last) : undefined;
      if (name === 'tail' || name === 'head')
        return { command: label, how: `piped into \`${last?.argv.join(' ') ?? name}\`` };
    }
    if (c.next === '||' || c.next === ';') {
      const after = parts[i + 1]?.argv ?? [];
      if (after.length === 1 && (after[0] === 'true' || after[0] === ':')) {
        return { command: label, how: `followed by \`${c.next} ${after[0]}\`` };
      }
    }
  }
  return undefined;
}

const SKIP_ENV = /** @type {Record<string, (v: string) => boolean>} */ ({
  HUSKY: (v) => v === '0' || v === 'false',
  HUSKY_SKIP_HOOKS: (v) => v !== '' && v !== '0',
  SKIP: (v) => v !== '',
  SKIP_SIMPLE_GIT_HOOKS: (v) => v !== '' && v !== '0',
  LEFTHOOK: (v) => v === '0' || v === 'false',
  PRE_COMMIT_ALLOW_NO_CONFIG: (v) => v !== '' && v !== '0',
});

const COMMIT_ARG_FLAGS = new Set(['m', 'F', 'c', 'C', 't']);

/**
 * A git command that skips hooks: --no-verify / -n, a hook-skip variable, or core.hooksPath.
 * @param {string} command
 * @returns {string | undefined}
 */
export function skipsHooks(command) {
  /** @type {Record<string, string>} */
  const chainEnv = {};
  for (const c of parseCommand(command)) {
    Object.assign(chainEnv, c.exports);
    const git = gitCommand(c);
    if (git === undefined) continue;
    const env = { ...chainEnv, ...c.env };
    if (GIT_WRITES.has(git.sub)) {
      for (const [name, isSkip] of Object.entries(SKIP_ENV)) {
        const v = env[name];
        if (v !== undefined && isSkip(v))
          return `${name}=${v} skips the hooks of \`git ${git.sub}\``;
      }
      if (git.config.some((kv) => /^core\.hooksPath=/i.test(kv)))
        return `\`git -c core.hooksPath=…\` bypasses the hooks of \`git ${git.sub}\``;
    }
    if (git.sub === 'commit') {
      for (const a of git.args) {
        if (a === '--') break;
        if (a === '--no-verify') return '`git commit --no-verify` skips the commit hooks';
        if (/^-[A-Za-z]+$/.test(a)) {
          let found = false;
          for (const ch of a.slice(1)) {
            if (ch === 'n') found = true;
            if (found || COMMIT_ARG_FLAGS.has(ch)) break;
          }
          if (found) return `\`git commit ${a}\` skips the commit hooks (-n is --no-verify)`;
        }
      }
    } else if (
      ['push', 'merge', 'rebase', 'am', 'cherry-pick'].includes(git.sub) &&
      git.args.includes('--no-verify')
    ) {
      return `\`git ${git.sub} --no-verify\` skips the hooks`;
    }
  }
  return undefined;
}

/**
 * A force push that would rewrite the default branch (or an unknown target, which may be it).
 * @param {string} command
 * @param {string} defaultBranch
 * @param {string | undefined} currentBranch
 * @returns {string | undefined}
 */
export function forcePushToDefault(command, defaultBranch, currentBranch) {
  for (const c of parseCommand(command)) {
    const git = gitCommand(c);
    if (git?.sub !== 'push') continue;
    const args = git.args;
    const force = args.find(
      (a) =>
        a === '--force' ||
        a.startsWith('--force-with-lease') ||
        a.startsWith('--force-if-includes') ||
        /^-[A-Za-z]*f[A-Za-z]*$/.test(a),
    );
    const specs = args.filter((a) => !a.startsWith('-')).slice(1);
    const plus = specs.filter((s) => s.startsWith('+'));
    if (force === undefined && plus.length === 0) continue;
    if (args.some((a) => a === '--all' || a === '--mirror' || a === '--branches'))
      return `\`git push ${force ?? ''}\` with --all rewrites ${defaultBranch}`;
    const forced = force !== undefined ? specs : plus;
    /** @param {string} s */
    const target = (s) => {
      const r = s.replace(/^\+/, '');
      const dst = (r.includes(':') ? r.slice(r.lastIndexOf(':') + 1) : r).replace(
        /^refs\/heads\//,
        '',
      );
      return dst === 'HEAD' || dst === '' ? currentBranch : dst;
    };
    const targets = forced.length > 0 ? forced.map(target) : [currentBranch];
    if (targets.includes(defaultBranch))
      return `\`git push ${force ?? plus[0] ?? ''}\` rewrites the default branch ${defaultBranch}`;
    if (targets.includes(undefined))
      return `\`git push ${force ?? plus[0] ?? ''}\` rewrites a branch Strop can't name, which may be ${defaultBranch}`;
  }
  return undefined;
}

/**
 * Whether a policy blocks a command, and the message that explains why.
 * @param {Policy} policy
 * @param {string} command
 * @param {string | undefined} [currentBranch]
 * @returns {Decision}
 */
export function decide(policy, command, currentBranch) {
  const extra = policy.checks.map((c) => ({
    kind: c.kind,
    regex: new RegExp(c.regex, (c.flags ?? '').replace('g', '')),
  }));
  const footer = `(Strop rule ${policy.rule}: ${policy.title}${policy.evidence.length > 0 ? `; evidence: ${policy.evidence.join(', ')}` : ''})`;
  for (const p of policy.policies) {
    if (p === 'masked-output') {
      const m = maskedOutput(command, extra);
      if (m !== undefined) {
        return {
          block: true,
          reason:
            `Blocked: \`${m.command}\` is ${m.how}, so the command's exit status is lost and a failure would look like success. ` +
            `Redirect the output to a file instead and read it: \`${m.command} > "\${TMPDIR:-/tmp}/out.txt" 2>&1; echo "exit=$?"\`. ${footer}`,
        };
      }
    } else if (p === 'no-verify') {
      const why = skipsHooks(command);
      if (why !== undefined) {
        return {
          block: true,
          reason: `Blocked: ${why}. Fix what the hook reports and commit again, or ask the user to bypass it. ${footer}`,
        };
      }
    } else {
      const why = forcePushToDefault(command, policy.defaultBranch, currentBranch);
      if (why !== undefined) {
        return {
          block: true,
          reason: `Blocked: ${why}. Push to a branch and open a pull request, or ask the user. ${footer}`,
        };
      }
    }
  }
  return { block: false };
}

/**
 * The branch checked out in a directory, if git can tell.
 * @param {string} cwd
 * @returns {string | undefined}
 */
function currentBranch(cwd) {
  try {
    const b = execFileSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    return b === '' || b === 'HEAD' ? undefined : b;
  } catch {
    return undefined;
  }
}

/**
 * The hook entry point: reads Claude Code's PreToolUse JSON from stdin and exits 2 (block, with
 * the reason on stderr) or 0 (allow). Input it can't read, or a crash, is not silent: it prints a
 * warning naming the rule and exits 1, which Claude Code shows without blocking the call. A
 * broken hook must not stop all work, and must not look like a passing one either.
 * @param {Policy} policy
 */
export function runHook(policy) {
  /** @param {string} what */
  const warn = (what) => {
    process.stderr.write(
      `Strop hook for rule ${policy.rule} did not check this call: ${what}. The call was allowed; fix or regenerate the hook (\`strop propose --refresh ${policy.rule}\`).\n`,
    );
    process.exit(1);
  };
  let input = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (d) => (input += String(d)));
  process.stdin.on('error', (err) => warn(`could not read stdin (${err.message})`));
  process.stdin.on('end', () => {
    /** @type {unknown} */
    let event;
    try {
      event = JSON.parse(input);
    } catch {
      warn(
        `its input is not JSON (${input.trim() === '' ? 'empty' : `${input.length} characters`})`,
      );
    }
    if (typeof event !== 'object' || event === null) return warn('its input is not a JSON object');
    const e =
      /** @type {{ tool_name?: unknown, tool_input?: { command?: unknown }, cwd?: unknown }} */ (
        event
      );
    if (e.tool_name !== 'Bash') process.exit(0);
    const command = e.tool_input?.command;
    if (typeof command !== 'string') return warn('the Bash call has no command string');
    /** @type {Decision} */
    let d;
    try {
      d = decide(policy, command, currentBranch(typeof e.cwd === 'string' ? e.cwd : process.cwd()));
    } catch (err) {
      return warn(`it crashed (${err instanceof Error ? err.message : String(err)})`);
    }
    if (d.block) {
      process.stderr.write(`${d.reason}\n`);
      process.exit(2);
    }
    process.exit(0);
  });
}
