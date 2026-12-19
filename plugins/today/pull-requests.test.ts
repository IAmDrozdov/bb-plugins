import { expect, it } from "vitest";
import { fetchPullRequests, parsePullRequests } from "./pull-requests";

function node(overrides: Record<string, unknown> = {}) {
  return {
    number: 41,
    title: "Fix the login form",
    url: "https://github.com/acme/mono/pull/41",
    isDraft: false,
    updatedAt: "2026-12-14T08:00:00Z",
    baseRefName: "main",
    reviewDecision: "APPROVED",
    mergeable: "MERGEABLE",
    repository: { nameWithOwner: "acme/mono" },
    commits: { nodes: [{ commit: { statusCheckRollup: { state: "SUCCESS" } } }] },
    ...overrides,
  };
}
const response = (...nodes: unknown[]) => ({ data: { search: { issueCount: nodes.length, nodes } } });

it("maps a search response to rows", () => {
  expect(parsePullRequests(response(node())).prs).toEqual([
    {
      repo: "acme/mono",
      number: 41,
      title: "Fix the login form",
      url: "https://github.com/acme/mono/pull/41",
      draft: false,
      base: "main",
      updatedAt: "2026-12-14T08:00:00Z",
      review: "approved",
      checks: "passing",
      conflicts: false,
    },
  ]);
});

it("reads a draft with no checks, no review and a conflict", () => {
  const [row] = parsePullRequests(
    response(node({ isDraft: true, reviewDecision: null, mergeable: "CONFLICTING", commits: { nodes: [] } })),
  ).prs;

  expect(row).toMatchObject({ draft: true, review: "none", checks: "none", conflicts: true });
});

it.each([
  ["FAILURE", "failing"],
  ["ERROR", "failing"],
  ["PENDING", "pending"],
  ["EXPECTED", "pending"],
])("reads check state %s as %s", (state, checks) => {
  const commits = { nodes: [{ commit: { statusCheckRollup: { state } } }] };

  expect(parsePullRequests(response(node({ commits }))).prs[0]?.checks).toBe(checks);
});

it("skips issues a search without is:pr returns, and reports how many results there are", () => {
  const found = parsePullRequests({ data: { search: { issueCount: 73, nodes: [{}, node()] } } });

  expect(found.prs.map((row) => row.number)).toEqual([41]);
  expect(found.total).toBe(73);
});

it("rejects a pull request it cannot read instead of dropping it", () => {
  expect(() => parsePullRequests(response(node({ url: null })))).toThrow();
});

it("passes the search to gh and returns its rows", async () => {
  const calls: string[][] = [];
  const rows = await fetchPullRequests("is:pr author:@me", async (command, args) => {
    calls.push([command, ...args]);
    return { stdout: JSON.stringify(response(node())) };
  });

  expect(rows.prs).toHaveLength(1);
  expect(calls[0]?.slice(0, 3)).toEqual(["gh", "api", "graphql"]);
  expect(calls[0]?.at(-1)).toBe("q=is:pr author:@me");
});

it("says that gh is missing", async () => {
  const missing = Object.assign(new Error("spawn gh ENOENT"), { code: "ENOENT" });

  await expect(fetchPullRequests("q", () => Promise.reject(missing))).rejects.toThrow("не найден");
});

it("reports the first line gh printed when it fails", async () => {
  const failed = Object.assign(new Error("Command failed"), { stderr: "gh: To get started, run: gh auth login\nmore" });

  await expect(fetchPullRequests("q", () => Promise.reject(failed))).rejects.toThrow(
    "gh: To get started, run: gh auth login",
  );
});
