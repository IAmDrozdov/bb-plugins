import assert from "node:assert/strict";
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { hasMediaScript, withBase, withMediaScript, withoutWorkers } from "./media-frame.ts";
import { findMedia, mediaPart, mediaResponse, type MediaFile } from "./media.ts";

let base: string;
let report: string;

before(async () => {
  base = await realpath(await mkdtemp(path.join(os.tmpdir(), "reply-media-")));
  report = path.join(base, "project", "report.html");
  await mkdir(path.join(base, "project", "clips"), { recursive: true });
  await writeFile(report, "<video src='clips/a b.mp4'></video>");
  await writeFile(path.join(base, "project", "clips", "a b.mp4"), "0123456789");
  await writeFile(path.join(base, "project", "notes.txt"), "text");
  await writeFile(path.join(base, "project", "empty.mp4"), "");
  await writeFile(path.join(base, "other.mp4"), "other");
  await symlink(path.join(base, "other.mp4"), path.join(base, "project", "link.mp4"));
  await symlink(path.join(base, "project", "notes.txt"), path.join(base, "project", "disguised.mp4"));
});
after(() => rm(base, { recursive: true, force: true }));

test("a video in the report's folder or under it is found", async () => {
  for (const src of ["clips/a b.mp4", "./clips/a%20b.mp4", "clips/a b.mp4?v=2#t=5"]) {
    const file = await findMedia(report, src);
    assert.equal(file?.path, path.join(base, "project", "clips", "a b.mp4"), src);
    assert.equal(file?.type, "video/mp4");
    assert.equal(file?.size, 10);
  }
});

test("nothing outside the report's folder and nothing but media is found", async () => {
  const refused = [
    "../other.mp4", "%2e%2e/other.mp4", "link.mp4", "disguised.mp4", "notes.txt", "report.html", "empty.mp4", "missing.mp4", "clips",
    path.join(base, "project", "clips", "a b.mp4"), "https://example.com/a.mp4", "file:///etc/hosts", "", "%", "a\0.mp4",
  ];
  for (const src of refused) assert.equal(await findMedia(report, src), null, src);
});

const file: MediaFile = { path: "/x.mp4", name: "x.mp4", type: "video/mp4", size: 100 };

test("a range is cut to the file, and a wrong one is refused", () => {
  const cases: Array<[string | undefined, number, number, number]> = [
    [undefined, 200, 0, 99],
    ["bytes=0-", 206, 0, 99],
    ["bytes=10-19", 206, 10, 19],
    ["bytes=90-500", 206, 90, 99],
    ["bytes=-30", 206, 70, 99],
    ["bytes=-500", 206, 0, 99],
    ["bytes=0-1,5-6", 200, 0, 99],
    ["bytes=-", 200, 0, 99],
    ["pages=1-2", 200, 0, 99],
    ["bytes=100-", 416, 0, -1],
    ["bytes=20-10", 416, 0, -1],
    ["bytes=-0", 416, 0, -1],
  ];
  for (const [range, status, start, end] of cases) {
    const part = mediaPart(file, range);
    assert.deepEqual([part.status, part.start, part.end], [status, start, end], String(range));
  }
  assert.equal(mediaPart(file, "bytes=10-19").headers["content-range"], "bytes 10-19/100");
  assert.equal(mediaPart(file, "bytes=10-19").headers["content-length"], "10");
});

test("the answer streams the part asked for", async () => {
  const found = await findMedia(report, "clips/a b.mp4");
  const part = mediaResponse(found, "bytes=2-4");
  assert.equal(part.status, 206);
  assert.equal(await part.text(), "234");
  assert.equal(await mediaResponse(found, null).text(), "0123456789");
  assert.equal(mediaResponse(null, null).status, 404);
});

test("only a page with a video gets the script, and a path cannot end it", () => {
  assert.equal(withMediaScript("<p>a</p>", { report: "/r.html", cast: "TV" }), "<p>a</p>");
  const page = withMediaScript("<body><video src='a.mp4'></video></body>", { report: "/r.html", cast: "</script><b>" });
  assert.match(page, /<script data-bb-videos>[\s\S]*<\/script><\/body>$/);
  assert.equal(page.match(/<\/script>/g)?.length, 1);
  const script = /<script data-bb-videos>([\s\S]*)<\/script>/.exec(page)![1]!;
  assert.doesNotThrow(() => new Function(script));
  // A hidden slide hides its button too.
  assert.match(page, /all:initial;visibility:inherit;pointer-events:inherit/);
});

test("a page bb serves keeps its own addresses, gets the script once, and finds its files from a base", () => {
  const page = withMediaScript("<!doctype html><video src='a.mp4'></video>", { report: null, cast: "TV", side: "left" });
  assert.ok(hasMediaScript(page));
  assert.match(page, /\(\{"url":null,"label":"TV"/);
  assert.equal(withMediaScript(page, { report: null, cast: "TV" }), page);
  assert.match(withBase(page, 'http://127.0.0.1/a?b="c"&d'), /^<!doctype html><base href="http:\/\/127\.0\.0\.1\/a\?b=%22c%22&amp;d"><script>/);
});

test("the base goes after the doctype and follows the page's own base", () => {
  const address = "http://127.0.0.1/files/site/a.html";
  const base = (page: string) => /<base href="([^"]*)">/.exec(withBase(page, address))?.[1];
  for (const start of ["<!DOCTYPE html>", "\uFEFF<!doctype html>", "\n<!-- made by a tool --> <!-- > -->\n<!doctype html>"]) {
    assert.ok(withBase(`${start}<p>`, address).startsWith(`${start}<base href="${address}">`), start);
  }
  for (const page of ["<p>", "<!-- open <p>", "<!-- a --><p>", ""]) assert.ok(withBase(page, address).startsWith("<base "), page);
  assert.equal(base("<base target='_blank'><p>"), address);
  assert.equal(base("<base href='/x/'><p>"), "http://127.0.0.1/x/");
  assert.equal(base('<base target="_blank" href="./">'), "http://127.0.0.1/files/site/");
  assert.equal(base("<base href=https://example.com/b/>"), "https://example.com/b/");
  assert.equal(base("<base href='http://['>"), address);
});

test("a long run of comments or spaces before the doctype takes no time", () => {
  const started = performance.now();
  withBase(`${"<!-- a -->".repeat(50_000)}${" ".repeat(50_000)}<p>`, "http://127.0.0.1/");
  withBase("<base ".repeat(50_000), "http://127.0.0.1/");
  assert.ok(performance.now() - started < 1000);
});

test("service workers are taken away before the page's own scripts, and the doctype stays first", () => {
  assert.match(withoutWorkers("<!doctype html><script>a()</script>"), /^<!doctype html><script>delete [^<]*<\/script><script>a\(\)/);
});
