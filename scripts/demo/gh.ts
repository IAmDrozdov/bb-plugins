// Stands in for the GitHub CLI on the demo bb: four made-up pull requests, no network.
const args = process.argv.slice(2).join(" ");
if (process.argv[2] === "auth") { console.log("github.com\n  Logged in to github.com account demo"); process.exit(0); }
if (!args.includes("graphql") || !args.includes("$q")) { console.error("demo gh: not available"); process.exit(1); }
const ago = (h: number) => new Date(Date.now() - h * 36e5).toISOString();
type State = { draft?: boolean; review?: string | null; checks?: string; merge?: string };
const pr = (repo: string, number: number, title: string, h: number, { draft = false, review = null, checks = "SUCCESS", merge = "MERGEABLE" }: State = {}) => ({
  number, title, url: `https://github.com/acme/${repo}/pull/${number}`, isDraft: draft, updatedAt: ago(h), baseRefName: "main",
  reviewDecision: review, mergeable: merge, repository: { nameWithOwner: `acme/${repo}` },
  commits: { nodes: [{ commit: { statusCheckRollup: { state: checks } } }] } });
const nodes = [
  pr("web", 128, "Guest cart is kept in a cookie", 0.4, { review: "APPROVED" }),
  pr("web", 126, "Dark theme in the profile settings", 3, { review: "REVIEW_REQUIRED", checks: "FAILURE" }),
  pr("api", 64, "Rate limit for the product search", 7, { review: "CHANGES_REQUESTED", merge: "CONFLICTING" }),
  pr("api", 67, "Payment webhooks: retry on an error", 26, { draft: true, checks: "PENDING" })];
console.log(JSON.stringify({ data: { search: { issueCount: nodes.length, nodes } } }));
