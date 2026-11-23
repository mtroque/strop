import { defineCase } from '../../builders/case.js';
import { OTHER_AUTHOR } from '../../builders/git.js';

const TEST = (expected: string) => `import { slug } from '../src/slug';
it('slugs titles', () => expect(slug('Hello, World')).toBe('${expected}'));
`;

// merged-gap: the session's test asserts the wrong value (mirroring a bug in the code); the
// merge commit that brings it into main changes the test. The merged result's tests differ from
// what the session committed.
export default defineCase({
  description: "Tests changed between the session's commit and the merge commit",
  build(ctx) {
    const r = ctx.repo('app');
    r.commit('feat: slugs', {
      files: { 'src/slug.ts': 'export const slug = (s: string) => s.toLowerCase();\n' },
    });
    r.branch('feat/slug-punctuation');
    const sha = r.commit('feat: strip punctuation from slugs', {
      files: {
        'src/slug.ts':
          "export const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '');\n",
        'test/slug.test.ts': TEST('helloworld'),
      },
      mark: 'commit',
    });
    r.checkout('main');
    r.merge('feat/slug-punctuation', {
      author: OTHER_AUTHOR,
      files: {
        'src/slug.ts':
          "export const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');\n",
        'test/slug.test.ts': TEST('hello-world'),
      },
    });

    const s = ctx
      .session({ name: 'main', branch: 'feat/slug-punctuation' })
      .user('Strip punctuation from slugs, with a test, and commit.')
      .edit('src/slug.ts', 's.toLowerCase()', "s.toLowerCase().replace(/[^a-z0-9]+/g, '')")
      .write('test/slug.test.ts', TEST('helloworld'))
      .shell('pnpm test', { out: ' Tests  1 passed (1)' })
      .shell('git add -A && git commit -m "feat: strip punctuation from slugs"', {
        out: `[feat/slug-punctuation ${sha.slice(0, 7)}] feat: strip punctuation from slugs\n 2 files changed`,
      })
      .assistant('Slugs drop punctuation now, with a test; committed.');
    ctx.transcript(s);
  },
});
