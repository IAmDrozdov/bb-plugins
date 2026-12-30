import assert from "node:assert/strict";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { createFileFinder, type FileTarget, type ThreadPlace } from "./find-files.ts";

let base: string;
const put = async (file: string) => {
  await mkdir(path.dirname(path.join(base, file)), { recursive: true });
  await writeFile(path.join(base, file), "x");
};

before(async () => {
  base = await realpath(await mkdtemp(path.join(os.tmpdir(), "reply-find-")));
  for (const file of ["shop/README.md", "shop/docs/README.md", "shop/build/out.log", "storage/draft.html", "reports/a/2026-01-02-cart.html", "reports/a/clips/after.mp4", "reports/b/clips/after.mp4", "reports/b/index.html", "home/list.csv"]) await put(file);
});
after(() => rm(base, { recursive: true, force: true }));

/** bb's search knows these files of the folder. It leaves out ignored ones, such as `build/out.log`. */
const listed = ["README.md", "docs/README.md", "src/cart/total.ts", "src/index.ts", "src/cart/index.ts", "src/subtotal.ts"];

/** A file of an extra folder of the thread comes with its whole path. */
const extra = ["/extra/api/src/routes.ts", "/extra/api/src/subtotal.ts"];

function finder(more: Partial<ThreadPlace> = {}, remote = false) {
  const asked: string[] = [];
  const place: ThreadPlace = {
    hostId: "host_1",
    folders: [
      {
        root: remote ? null : path.join(base, "shop"),
        search: async (name) => {
          asked.push(name);
          if (name === "broken.ts") throw new Error("the search is down");
          return [...listed, ...extra].filter((file) => file.includes(path.posix.basename(name)));
        },
        target: (file) => (path.isAbsolute(file) ? { kind: "host", hostId: "host_1", path: file } : { kind: "workspace", environmentId: "env_1", path: file }),
      },
      { root: remote ? null : path.join(base, "storage"), search: async () => [], target: (file) => ({ kind: "thread-storage", threadId: "thr_1", path: file }) },
    ],
    ...more,
  };
  const find = createFileFinder({ placeOf: async () => place, reportRoots: async () => [path.join(base, "reports"), path.join(base, "none")], expandHome: (file) => file.replace(/^~/, path.join(base, "home")) });
  return { asked, find: async (...names: string[]) => (await find("thr_1", names)).map((target: FileTarget | null) => target && `${target.kind} ${target.path.replace(base, "")}`) };
}

test("a name is looked for in the thread's folder, its storage and the reports, in this order", async () => {
  const { find } = finder();
  assert.deepEqual(await find("total.ts", "cart/total.ts", "draft.html", "2026-01-02-cart.html", "missing.ts"), [
    "workspace src/cart/total.ts",
    "workspace src/cart/total.ts",
    "thread-storage draft.html",
    "host /reports/a/2026-01-02-cart.html",
    null,
  ]);
});

test("a path from the folder wins, also for an ignored file, and a name with two owners is no link", async () => {
  const { find } = finder();
  assert.deepEqual(await find("README.md", "build/out.log", "index.ts", "clips/after.mp4", "b/clips/after.mp4"), [
    "workspace README.md",
    "workspace build/out.log",
    null,
    null,
    "host /reports/b/clips/after.mp4",
  ]);
});

test("a whole path must be a file, and a name without an extension is not searched for", async () => {
  const { find, asked } = finder();
  assert.deepEqual(await find("~/list.csv", path.join(base, "shop"), path.join(base, "none.md"), "origin/main"), ["host /home/list.csv", null, null, null]);
  assert.deepEqual(asked, []);
});

test("on another machine only bb's own search answers", async () => {
  const { find } = finder({ hostId: null }, true);
  assert.deepEqual(await find("total.ts", "build/out.log", path.join(base, "home/list.csv"), "2026-01-02-cart.html"), ["workspace src/cart/total.ts", null, null, null]);
});

test("a file of an extra folder opens by its whole path, and a name it shares with the main folder is no link", async () => {
  const { find } = finder();
  assert.deepEqual(await find("routes.ts", "api/src/routes.ts", "subtotal.ts", "src/subtotal.ts"), ["host /extra/api/src/routes.ts", "host /extra/api/src/routes.ts", null, null]);
});

test("a failed search gives no link, not the next place's file of that name", async () => {
  await put("reports/a/broken.ts");
  const { find } = finder();
  assert.deepEqual(await find("broken.ts", "total.ts"), [null, "workspace src/cart/total.ts"]);
});
