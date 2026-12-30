import assert from "node:assert/strict";
import { test } from "node:test";
import { fileNameOf } from "./file-names.ts";

test("a name with a folder or an extension is a file, with the lines after it", () => {
  assert.deepEqual(fileNameOf("total.ts"), { name: "total.ts", lines: null });
  assert.deepEqual(fileNameOf("./cart/total.ts:12"), { name: "cart/total.ts", lines: { start: 12, end: 12 } });
  assert.deepEqual(fileNameOf("total.ts:12-20"), { name: "total.ts", lines: { start: 12, end: 20 } });
  assert.deepEqual(fileNameOf("total.ts:12:7"), { name: "total.ts", lines: { start: 12, end: 12 } });
  assert.deepEqual(fileNameOf("notes.md#L3-L9"), { name: "notes.md", lines: { start: 3, end: 9 } });
  assert.deepEqual(fileNameOf("total.ts:20-12"), { name: "total.ts", lines: { start: 20, end: 20 } });
  assert.equal(fileNameOf("app/[id]/(shop)/page.tsx")?.name, "app/[id]/(shop)/page.tsx");
  assert.equal(fileNameOf("~/my reports/a b.html")?.name, "~/my reports/a b.html");
  assert.equal(fileNameOf("отчёт.html")?.name, "отчёт.html");
});

test("commands, addresses, patterns and plain words are not files", () => {
  for (const text of ["npm test", "cat notes.md", "https://example.com/a.html", "*.ts", "src/**/a.ts", "total", "1.5", "a()", "src/", "../a.ts", "a/../b.ts", "", "a", "a\nb.ts", `${"a".repeat(400)}.ts`]) {
    assert.equal(fileNameOf(text), null, text);
  }
});

test("a long text is refused at once", () => {
  const started = performance.now();
  for (const text of ["1".repeat(400_000), ":1".repeat(200_000), "a.".repeat(199)]) fileNameOf(text);
  assert.ok(performance.now() - started < 200);
});
