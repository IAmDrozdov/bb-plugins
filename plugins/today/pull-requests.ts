// The user's open pull requests, read through the GitHub CLI's signed-in account.
import { z } from "zod";

export const pullRequestSchema = z.object({
  repo: z.string(),
  number: z.number(),
  title: z.string(),
  url: z.string(),
  draft: z.boolean(),
  base: z.string(),
  updatedAt: z.string(),
  review: z.enum(["approved", "changes-requested", "review-required", "none"]),
  checks: z.enum(["passing", "failing", "pending", "none"]),
  conflicts: z.boolean(),
});
export type PullRequest = z.infer<typeof pullRequestSchema>;

/** `total` is how many results the search has; `prs` holds at most the first page. */
export interface Found {
  prs: PullRequest[];
  total: number;
}

const QUERY = `query($q: String!) {
  search(query: $q, type: ISSUE, first: 50) {
    issueCount
    nodes {
      ... on PullRequest {
        number title url isDraft updatedAt baseRefName reviewDecision mergeable
        repository { nameWithOwner }
        commits(last: 1) { nodes { commit { statusCheckRollup { state } } } }
      }
    }
  }
}`;

const responseSchema = z.object({
  data: z.object({ search: z.object({ issueCount: z.number(), nodes: z.array(z.record(z.string(), z.unknown())) }) }),
});
const nodeSchema = z.object({
  number: z.number(),
  title: z.string(),
  url: z.string(),
  isDraft: z.boolean(),
  updatedAt: z.string(),
  baseRefName: z.string(),
  reviewDecision: z.string().nullable(),
  mergeable: z.string(),
  repository: z.object({ nameWithOwner: z.string() }),
  commits: z.object({
    nodes: z.array(z.object({ commit: z.object({ statusCheckRollup: z.object({ state: z.string() }).nullable() }) })),
  }),
});

const REVIEW: Record<string, PullRequest["review"]> = {
  APPROVED: "approved",
  CHANGES_REQUESTED: "changes-requested",
  REVIEW_REQUIRED: "review-required",
};
const CHECKS: Record<string, PullRequest["checks"]> = {
  SUCCESS: "passing",
  FAILURE: "failing",
  ERROR: "failing",
  PENDING: "pending",
  EXPECTED: "pending",
};

/** Rows from a `gh api graphql` search response, in the order GitHub returned them. */
export function parsePullRequests(json: unknown): Found {
  const { issueCount, nodes } = responseSchema.parse(json).data.search;
  // A search without `is:pr` also matches issues, which come back as empty objects.
  const prs = nodes
    .filter((node) => Object.keys(node).length > 0)
    .map((node) => nodeSchema.parse(node))
    .map((node) => ({
      repo: node.repository.nameWithOwner,
      number: node.number,
      title: node.title,
      url: node.url,
      draft: node.isDraft,
      base: node.baseRefName,
      updatedAt: node.updatedAt,
      review: REVIEW[node.reviewDecision ?? ""] ?? "none",
      checks: CHECKS[node.commits.nodes[0]?.commit.statusCheckRollup?.state ?? ""] ?? "none",
      conflicts: node.mergeable === "CONFLICTING",
    }));
  return { prs, total: issueCount };
}

export type Exec = (command: string, args: string[]) => Promise<{ stdout: string }>;

/** Runs the search; a failure is rethrown with a message the page can show. */
export async function fetchPullRequests(search: string, exec: Exec): Promise<Found> {
  let stdout: string;
  try {
    ({ stdout } = await exec("gh", ["api", "graphql", "-f", `query=${QUERY}`, "-f", `q=${search}`]));
  } catch (error) {
    const failure = error as NodeJS.ErrnoException & { stderr?: string };
    if (failure.code === "ENOENT") throw new Error("GitHub CLI (gh) не найден на этой машине.");
    const detail = failure.stderr?.trim().split("\n")[0];
    throw new Error(detail === undefined || detail === "" ? failure.message : detail);
  }
  return parsePullRequests(JSON.parse(stdout));
}
