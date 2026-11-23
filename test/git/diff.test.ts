import { describe, expect, it } from 'vitest';
import { parseDiff } from '../../src/git/diff.js';

const DIFF = `diff --git a/src/a.ts b/src/a.ts
index 1111111..2222222 100644
--- a/src/a.ts
+++ b/src/a.ts
@@ -3 +3,2 @@ export function a() {
-  return 1;
+  // @ts-ignore
+  return x;
diff --git a/test/old.test.ts b/test/old.test.ts
deleted file mode 100644
index 3333333..0000000
--- a/test/old.test.ts
+++ /dev/null
@@ -1,2 +0,0 @@
-it('works', () => {
-  expect(1).toBe(1);
diff --git a/src/new.ts b/src/new.ts
new file mode 100644
index 0000000..4444444
--- /dev/null
+++ b/src/new.ts
@@ -0,0 +1 @@
+export const n = 1;
diff --git a/src/before.ts b/src/after.ts
similarity index 90%
rename from src/before.ts
rename to src/after.ts
index 5555555..6666666 100644
--- a/src/before.ts
+++ b/src/after.ts
@@ -10 +10 @@
-old line
+new line
`;

describe('parseDiff', () => {
  const files = parseDiff(DIFF);

  it('reads each file with its status', () => {
    expect(files.map((f) => [f.path, f.status, f.oldPath])).toEqual([
      ['src/a.ts', 'modified', undefined],
      ['test/old.test.ts', 'deleted', undefined],
      ['src/new.ts', 'added', undefined],
      ['src/after.ts', 'renamed', 'src/before.ts'],
    ]);
  });

  it('numbers added lines in the new file and removed lines in the old one', () => {
    expect(files[0]?.added).toEqual([
      { line: 3, text: '  // @ts-ignore' },
      { line: 4, text: '  return x;' },
    ]);
    expect(files[0]?.removed).toEqual([{ line: 3, text: '  return 1;' }]);
    expect(files[1]?.removed.map((l) => l.line)).toEqual([1, 2]);
    expect(files[3]?.added).toEqual([{ line: 10, text: 'new line' }]);
  });

  it('returns nothing for an empty diff', () => {
    expect(parseDiff('')).toEqual([]);
  });
});
