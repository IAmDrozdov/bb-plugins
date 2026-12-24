import { DatabaseSync } from "node:sqlite";
import { expect, test } from "vitest";
import type { SavedVersion } from "./saved-contract.js";
import { savedReports } from "./saved-store.js";

/** The store on an in-memory database with the few calls of bb it uses. */
function store() {
  const db = Object.assign(new DatabaseSync(":memory:"), { transaction: <T>(run: T) => run });
  const bb = {
    storage: { database: () => db, migrate: (_db: unknown, statements: string[]) => statements.forEach((sql) => db.exec(sql)) },
    experimental_hooks: { on: () => undefined },
  };
  return savedReports(bb as unknown as Parameters<typeof savedReports>[0]);
}
const page = (html: string) => ({ threadId: "thr_a", sourceKey: "file:/r.html", title: "r.html", messageSeq: 1, html });

test("a saved page is recognised and can be taken back", () => {
  const saved = store();
  expect(saved.find("thr_a", "file:/r.html", "one")).toEqual({ version: null, older: false });
  const { version } = saved.save(page("one"));
  expect(saved.find("thr_a", "file:/r.html", "one").version?.id).toBe(version.id);
  expect(saved.remove("thr_a", version.id)).toEqual({ removed: true });
  expect(saved.find("thr_a", "file:/r.html", "one")).toEqual({ version: null, older: false });
  expect(saved.list("thr_a")).toEqual([]);
});

test("taking back a new version keeps the older one", () => {
  const saved = store();
  saved.save(page("one"));
  expect(saved.find("thr_a", "file:/r.html", "two")).toEqual({ version: null, older: true });
  const second = saved.save(page("two")).version;
  saved.remove("thr_a", second.id);
  expect(saved.list("thr_a").map((version: SavedVersion) => version.version)).toEqual([1]);
  expect(saved.find("thr_a", "file:/r.html", "one").version?.version).toBe(1);
  expect(saved.save(page("two")).version.version).toBe(2);
});

test("the id of a removed version is not given to another report", () => {
  const saved = store();
  const first = saved.save(page("one")).version;
  saved.remove("thr_a", first.id);
  const other = saved.save({ ...page("two"), sourceKey: "file:/other.html" }).version;
  expect(other.id).toBeGreaterThan(first.id);
  expect(() => saved.read("thr_a", first.id)).toThrow("not found");
});

test("another thread cannot remove a version, and a theme switch is the same page", () => {
  const saved = store();
  const { version } = saved.save(page('<style id="bb-theme">light</style>x'));
  expect(saved.remove("thr_b", version.id)).toEqual({ removed: false });
  expect(saved.find("thr_a", "file:/r.html", '<style id="bb-theme">dark</style>x').version?.id).toBe(version.id);
});
