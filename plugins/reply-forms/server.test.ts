import assert from "node:assert/strict";
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { pathToFileURL } from "node:url";
import { parseRoots, readReport, reportPage } from "./server.ts";

let base: string;
let root: string;
let outside: string;

before(async () => {
  base = await realpath(await mkdtemp(path.join(os.tmpdir(), "reply-forms-")));
  root = path.join(base, "reports");
  outside = path.join(base, "outside");
  await mkdir(path.join(root, "project"), { recursive: true });
  await mkdir(outside);
  await writeFile(path.join(root, "project", "ok.html"), "<h1>ok</h1>");
  await writeFile(path.join(root, "notes.txt"), "text");
  await writeFile(path.join(outside, "secret.html"), "<h1>secret</h1>");
  await symlink(path.join(outside, "secret.html"), path.join(root, "link.html"));
  await symlink(path.join(root, "notes.txt"), path.join(root, "disguised.html"));
});
after(async () => {
  await rm(base, { recursive: true, force: true });
});

async function code(file: string, roots = [root]) {
  const result = await readReport(file, roots);
  return result.kind === "error" ? result.code : "html";
}

test("report folders come from lines or commas, absolute or ~/", () => {
  assert.deepEqual(parseRoots("~/work-reports\n/tmp/a, relative/b\n\n"), [
    path.join(os.homedir(), "work-reports"),
    "/tmp/a",
  ]);
});

test("a report inside an allowed folder is read, by path or by file URL", async () => {
  const file = path.join(root, "project", "ok.html");
  const result = await readReport(file, [root]);
  assert.ok(result.kind === "html");
  assert.equal(result.content, "<h1>ok</h1>");
  assert.equal(result.name, "ok.html");
  assert.equal(await code(pathToFileURL(file).href), "html");
});

test("paths that leave the allowed folders are refused", async () => {
  assert.equal(await code(path.join(outside, "secret.html")), "not-allowed");
  assert.equal(await code(path.join(root, "..", "outside", "secret.html")), "not-allowed");
  assert.equal(await code(path.join(root, "link.html")), "not-allowed");
  assert.equal(await code(path.join(root, "project", "ok.html"), []), "not-allowed");
  assert.equal(await code(path.join(root, "project", "ok.html"), [path.join(base, "missing")]), "not-allowed");
});

test("only existing HTML files with an absolute path are shown", async () => {
  assert.equal(await code("project/ok.html"), "bad-path");
  assert.equal(await code(path.join(root, "notes.txt")), "not-html");
  assert.equal(await code(path.join(root, "disguised.html")), "not-html");
  assert.equal(await code(path.join(root, "project", "missing.html")), "not-found");
});

test("a report too large for the chat still opens as a page", async () => {
  const file = path.join(root, "project", "large.html");
  await writeFile(file, "<h1>map</h1>".padEnd(5 * 1024 * 1024 + 1));
  assert.equal(await code(file), "too-large");
  const page = reportPage(await readReport(file, [root], 6 * 1024 * 1024));
  assert.equal(page.status, 200);
  assert.match(await page.text(), /<h1>map/);
  assert.equal(reportPage(await readReport(file, [root])).status, 413);
});

test("the browser page has no access to bb, and a refused file is not a page", async () => {
  const page = reportPage(await readReport(path.join(root, "project", "ok.html"), [root]));
  assert.equal(page.status, 200);
  assert.match(await page.text(), /^<script>delete Navigator\.prototype\.serviceWorker<\/script><h1>ok<\/h1>$/);
  const policy = page.headers.get("content-security-policy") ?? "";
  assert.match(policy, /^sandbox /);
  assert.doesNotMatch(policy, /allow-same-origin/);

  const refused = reportPage(await readReport(path.join(outside, "secret.html"), [root]));
  assert.equal(refused.status, 403);
  assert.match(refused.headers.get("content-type") ?? "", /^text\/plain/);
  assert.equal(reportPage(await readReport(path.join(root, "none.html"), [root])).status, 404);
});
