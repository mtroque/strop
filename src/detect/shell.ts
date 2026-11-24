/**
 * A small shell lexer for the commands agents run. It is not a full shell parser: it splits a
 * command line into simple commands at control operators (&&, ||, ;, |, &, newlines, parentheses),
 * removes quotes, skips heredoc bodies, and separates leading NAME=value assignments from argv.
 * That is enough to match flags on the agent's own commands without matching text inside quoted
 * arguments or heredocs.
 */

export interface SimpleCommand {
  /** Leading NAME=value assignments, including those from `env NAME=value cmd`. */
  env: Record<string, string>;
  /** Words with quotes removed; wrappers like sudo, env, time and nohup are dropped. */
  argv: string[];
  /** Assignments made by `export NAME=value` (argv is empty for these). */
  exports: Record<string, string>;
  /** The control operator after this command ('|', '&&', '||', ';', '\n', ...), if any. */
  next?: string;
}

type Token = { op: string } | { word: string };

const OPERATORS = ['&&', '||', ';;', ';', '|&', '|', '&', '(', ')', '\n'];

/** Splits a command line into words and control operators. */
/** env options whose argument is the next word. */
const ENV_ARG_FLAGS = new Set(['-u', '--unset', '-C', '--chdir']);

export function tokenize(input: string): Token[] {
  const tokens: Token[] = [];
  const heredocs: string[] = [];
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
      // Skip heredoc bodies that start on the next line.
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
      // A comment runs to the end of the line.
      while (i < input.length && input.charAt(i) !== '\n') i += 1;
      continue;
    }
    if (c === '\\') {
      if (input.charAt(i + 1) === '\n') {
        i += 2; // line continuation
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
      // Command substitution: kept inside the word, not parsed.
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

function toSimple(words: string[]): SimpleCommand {
  const env: Record<string, string> = {};
  const exports: Record<string, string> = {};
  let i = 0;
  for (;;) {
    for (; i < words.length; i++) {
      const m = ASSIGNMENT.exec(words[i] ?? '');
      if (m?.[1] === undefined) break;
      env[m[1]] = m[2] ?? '';
    }
    const w = words[i];
    if (w === 'env') {
      i += 1;
      // Options; -u NAME and -C DIR take the next word as their argument.
      while ((words[i] ?? '').startsWith('-')) i += ENV_ARG_FLAGS.has(words[i] ?? '') ? 2 : 1;
      continue;
    }
    if (w !== undefined && WRAPPERS.has(w)) {
      i += 1;
      while ((words[i] ?? '').startsWith('-')) i += 1;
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

/** The simple commands in a command line, in order. */
export function parseCommand(input: string): SimpleCommand[] {
  const out: SimpleCommand[] = [];
  let words: string[] = [];
  for (const t of tokenize(input)) {
    if ('word' in t) {
      words.push(t.word);
    } else if (words.length > 0) {
      out.push({ ...toSimple(words), next: t.op });
      words = [];
    }
  }
  if (words.length > 0) out.push(toSimple(words));
  return out;
}

/**
 * The command name of a simple command, without its directory ("/tmp/x/pnpm" -> "pnpm").
 */
export function commandName(c: SimpleCommand): string | undefined {
  const first = c.argv[0];
  if (first === undefined) return undefined;
  return first.slice(first.lastIndexOf('/') + 1);
}

/** The words of a command without its redirections (2>&1, > file, < file). */
export function withoutRedirections(argv: readonly string[]): string[] {
  const out: string[] = [];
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

/** Whitespace-normalized form of a command line, for counting repeats. */
export function normalizeCommand(input: string): string {
  return input.trim().replace(/\s+/g, ' ');
}
