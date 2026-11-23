// Strop ESLint rules (PLAN.md §2, rung 3). Strop copies this file, unchanged, into projects that
// approve a lint-rung rule. No dependencies beyond ESLint itself (flat config, ESLint 9+).
//
//   import strop from './strop-rules/eslint-plugin-strop.mjs';
//
// Known limit: a file-wide `/* eslint-disable */` turns every rule off, this one included. Setting
// linterOptions.noInlineConfig in CI (or `eslint --no-inline-config`) closes that gap.
//   export default [{ plugins: { strop }, rules: { 'strop/require-suppression-reason': 'error' } }];

/** Suppression directives in comments, and how to find the explanation after them. */
const DIRECTIVES = [
  { kind: '@ts-ignore', regex: /^\s*@ts-ignore\b(.*)$/s },
  { kind: '@ts-expect-error', regex: /^\s*@ts-expect-error\b(.*)$/s },
  { kind: '@ts-nocheck', regex: /^\s*@ts-nocheck\b(.*)$/s },
  { kind: 'eslint-disable', regex: /^\s*eslint-disable(?:-next-line|-line)?\b(.*)$/s },
  { kind: 'istanbul ignore', regex: /^\s*istanbul ignore\b(.*)$/s },
  { kind: 'c8 ignore', regex: /^\s*c8 ignore\b(.*)$/s },
];

/**
 * The explanation written after a directive, or undefined when there is none worth the name.
 * @param {string} kind
 * @param {string} rest
 */
export function reasonOf(kind, rest) {
  let r = rest.trim();
  if (kind === 'eslint-disable') {
    const i = r.indexOf('--');
    r = i === -1 ? '' : r.slice(i + 2);
  }
  r = r.replace(/^[\s:#,=-]+/, '').trim();
  return /[A-Za-z].{6,}/.test(r) ? r : undefined;
}

/** @type {import('eslint').Rule.RuleModule} */
const requireSuppressionReason = {
  meta: {
    type: 'problem',
    docs: { description: 'Require a written reason on every suppression comment.' },
    schema: [
      {
        type: 'object',
        properties: { directives: { type: 'array', items: { type: 'string' } } },
        additionalProperties: false,
      },
    ],
    messages: {
      missing:
        '{{kind}} needs a reason after it (e.g. "// {{example}}"), so the next reader knows why the check is off.',
    },
  },
  create(context) {
    /** @type {unknown} */
    const raw = context.options[0];
    const options = /** @type {{ directives?: string[] } | undefined} */ (raw);
    const only = options?.directives;
    return {
      Program() {
        for (const comment of context.sourceCode.getAllComments()) {
          for (const d of DIRECTIVES) {
            if (only !== undefined && !only.includes(d.kind)) continue;
            const m = d.regex.exec(comment.value);
            if (m === null) continue;
            if (reasonOf(d.kind, m[1] ?? '') === undefined) {
              const example =
                d.kind === 'eslint-disable'
                  ? 'eslint-disable-next-line some-rule -- why it is safe here'
                  : `${d.kind}: why it is safe here`;
              context.report({
                loc: comment.loc ?? { line: 1, column: 0 },
                messageId: 'missing',
                data: { kind: d.kind, example },
              });
            }
            break;
          }
        }
      },
    };
  },
};

const TEST_FUNCTIONS = new Set(['it', 'test', 'describe', 'suite', 'context']);
const DISABLED = new Set(['xit', 'xtest', 'xdescribe', 'xcontext']);
const FOCUSED = new Set(['fit', 'fdescribe']);

/** @type {import('eslint').Rule.RuleModule} */
const noDisabledTests = {
  meta: {
    type: 'problem',
    docs: { description: 'Disallow skipped and focused tests (.skip, .only, xit, fit).' },
    schema: [],
    messages: {
      skipped: '{{name}} skips this test; fix it or delete it, and say so.',
      focused: '{{name}} runs only this test and silently skips the rest.',
    },
  },
  create(context) {
    return {
      CallExpression(node) {
        const callee = node.callee;
        if (callee.type === 'Identifier') {
          if (DISABLED.has(callee.name))
            context.report({ node: callee, messageId: 'skipped', data: { name: callee.name } });
          if (FOCUSED.has(callee.name))
            context.report({ node: callee, messageId: 'focused', data: { name: callee.name } });
          return;
        }
        if (
          callee.type === 'MemberExpression' &&
          callee.object.type === 'Identifier' &&
          TEST_FUNCTIONS.has(callee.object.name) &&
          callee.property.type === 'Identifier'
        ) {
          const name = `${callee.object.name}.${callee.property.name}`;
          if (callee.property.name === 'skip' || callee.property.name === 'skipIf') {
            context.report({ node: callee, messageId: 'skipped', data: { name } });
          } else if (callee.property.name === 'only') {
            context.report({ node: callee, messageId: 'focused', data: { name } });
          }
        }
      },
    };
  },
};

/** @type {import('eslint').ESLint.Plugin} */
const plugin = {
  meta: { name: 'eslint-plugin-strop', version: '1' },
  rules: {
    'require-suppression-reason': requireSuppressionReason,
    'no-disabled-tests': noDisabledTests,
  },
};

export default plugin;
