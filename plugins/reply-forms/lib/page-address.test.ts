import assert from "node:assert/strict";
import { test } from "node:test";
import { fileBeside, pagePlace } from "./page-address.ts";

test("bb's addresses name a file of a folder, a storage or a machine", () => {
  assert.deepEqual(pagePlace("/api/v1/environments/env_1/files/docs/a%20b.html"), { kind: "workspace", environmentId: "env_1", path: "docs/a b.html" });
  assert.deepEqual(pagePlace("/api/v1/threads/thr_1/thread-storage/files/clip.html"), { kind: "thread-storage", threadId: "thr_1", path: "clip.html" });
  assert.deepEqual(pagePlace("/api/v1/threads/thr_1/host-files/Users/me/a.html"), { kind: "host", threadId: "thr_1", path: "/Users/me/a.html" });
});

test("other addresses, and those that climb out, name nothing", () => {
  for (const address of [
    "/Users/me/a.html",
    "/api/v1/plugins/reply-forms/http/report",
    "https://example.com/api/v1/environments/env_1/files/a.html",
    "/api/v1/environments/env_1/files/",
    "/api/v1/environments/env_1/files/../../a.html",
    "/api/v1/environments/env_1/files/%2e%2e%2fa.html",
    "/api/v1/environments/env_1/files/a%00.html",
    "/api/v1/environments/env_1/files/%E0%A4%A",
  ]) {
    assert.equal(pagePlace(address), null, address);
  }
});

test("a page gets the videos and pictures of its own folder", () => {
  const page = "/api/v1/threads/thr_1/host-files/Users/me/site/a%20b.html";
  const folder = "/api/v1/threads/thr_1/host-files/Users/me/site";
  assert.equal(fileBeside(page, "clip.mp4"), `${folder}/clip.mp4`);
  assert.equal(fileBeside(page, " ./clips/my clip.MOV?v=2#t=5"), `${folder}/clips/my%20clip.MOV`);
  assert.equal(fileBeside(page, "clips/../poster.jpg"), `${folder}/poster.jpg`);
});

test("a page gets nothing from outside its folder and nothing but media", () => {
  const page = "/api/v1/threads/thr_1/host-files/Users/me/site/a.html";
  for (const src of [
    "../private.mp4",
    "clips/../../private.mp4",
    "%2e%2e/private.mp4",
    "clips%2f..%2f..%2fprivate.mp4",
    "..%2fprivate.mp4",
    "..\\private.mp4",
    "..%5cprivate.mp4",
    "/api/v1/threads/thr_1/host-files/Users/me/private.mp4",
    "/api/v1/threads/thr_1/host-files/Users/me/site2/private.mp4",
    "/api/v1/system/config",
    "//example.com/clip.mp4",
    "https://example.com/clip.mp4",
    "data:video/mp4;base64,AAAA",
    "blob:http://127.0.0.1/clip.mp4",
    "notes.txt",
    "a.html",
    "secret.json?x=.mp4",
    "secret.json#.mp4",
    "secret.json%00.mp4",
    "%E0%A4%A.mp4",
    "",
  ]) {
    assert.equal(fileBeside(page, src), null, src);
  }
  assert.equal(fileBeside("/Users/me/site/a.html", "clip.mp4"), null);
});
