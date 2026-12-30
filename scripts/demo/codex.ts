// Stands in for the Codex CLI on the demo bb: every turn hits the five-hour limit. No model, no sign-in.
import { randomUUID } from "node:crypto";
import { createInterface } from "node:readline";

if (process.argv.includes("--version")) { console.log("codex-cli 0.150.0"); process.exit(0); }
if (process.argv[2] !== "app-server") process.exit(1);

type Message = { id?: number | string; method?: string; params?: Record<string, unknown> };
const send = (message: object) => process.stdout.write(`${JSON.stringify(message)}\n`);
const now = () => Math.floor(Date.now() / 1000);
/** The next full hour but one, so the picture shows a round time. */
const resetsAt = (Math.floor(now() / 3600) + 2) * 3600;
const model = "gpt-6-sol";
const effort = { reasoningEffort: "medium", description: "Demo" };
const limits = {
  limitId: "codex", limitName: null, normalModelSlug: null, planType: "team", individualLimit: null, spendControlReached: false,
  primary: { usedPercent: 100, windowDurationMins: 300, resetsAt },
  secondary: { usedPercent: 20, windowDurationMins: 10_080, resetsAt: resetsAt + 5 * 86_400 },
  credits: { hasCredits: false, unlimited: false, balance: null }, rateLimitReachedType: "workspace_owner_credits_depleted",
};
const thread = (id: string) => ({
  id, sessionId: id, forkedFromId: null, parentThreadId: null, preview: "", ephemeral: false, section: null, sectionEnteredAt: null, projectId: null,
  historyMode: "legacy", modelProvider: "openai", model, reasoningEffort: "medium", createdAt: now(), updatedAt: now(), recencyAt: null,
  status: { type: "idle" }, path: null, cwd: process.cwd(), cliVersion: "0.150.0", originator: null, source: "appServer", threadSource: null,
  agentNickname: null, agentRole: null, gitInfo: null, name: null, turns: [],
});
const turn = (id: string, status: string, error: object | null = null) => ({
  id, clientTurnId: null, rootTurnId: null, items: [], itemsView: "full", status, error, startedAt: now(), completedAt: null, durationMs: null,
});

function answer(method: string, params: Record<string, unknown>): object {
  if (method === "initialize") return { userAgent: "codex-demo", codexHome: process.env.CODEX_HOME ?? "/tmp", platformFamily: "unix", platformOs: "macos" };
  if (method === "account/read") return { account: { type: "chatgpt", email: "demo@example.com", planType: "team" }, userId: null, requiresOpenaiAuth: true };
  if (method === "account/rateLimits/read")
    return { ordinaryUsageAllowed: false, rateLimits: limits, rateLimitsByLimitId: { codex: limits }, rateLimitResetCredits: null, accountId: "demo", rateLimitUpsell: null };
  if (method === "model/list")
    return { nextCursor: null, data: [{
      id: model, model, upgrade: null, upgradeInfo: null, availabilityNux: null, displayName: "GPT-6-Sol", description: "Demo", modelSpecialty: null, hidden: false,
      supportedReasoningEfforts: [effort], defaultReasoningEffort: "medium", inputModalities: ["text"], supportsPersonality: false, multiAgentVersion: null,
      additionalSpeedTiers: [], serviceTiers: [], defaultServiceTier: null, availableAccessPrograms: null, isDefault: true,
    }] };
  if (method === "thread/start" || method === "thread/resume") {
    const id = typeof params.threadId === "string" ? params.threadId : randomUUID();
    return { thread: thread(id), model, modelProvider: "openai", serviceTier: null, disabledPluginIds: [], cwd: process.cwd(), instructionSources: [],
      approvalPolicy: "on-request", approvalsReviewer: "user", sandbox: { type: "dangerFullAccess" }, reasoningEffort: "medium" };
  }
  if (method === "config/read") return { config: {}, origins: {}, layers: null };
  if (method === "skills/list") return { data: [] };
  return {};
}

function fail(threadId: string, id: string) {
  const error = { message: "Your workspace is out of credits. Add credits to continue.", codexErrorInfo: "usageLimitExceeded", additionalDetails: null, misalignment: null };
  const notify = (method: string, params: object) => send({ method, params });
  notify("turn/started", { threadId, turn: turn(id, "inProgress") });
  notify("account/rateLimits/updated", { rateLimits: limits });
  notify("error", { error, willRetry: false, threadId, turnId: id });
  notify("turn/completed", { threadId, turn: turn(id, "failed", error) });
}

createInterface({ input: process.stdin }).on("line", (line) => {
  const { id, method, params = {} } = JSON.parse(line) as Message;
  if (id === undefined || method === undefined) return;
  if (method !== "turn/start") return send({ id, result: answer(method, params) });
  const turnId = randomUUID();
  send({ id, result: { turn: turn(turnId, "inProgress") } });
  setTimeout(() => fail(String(params.threadId), turnId), 300);
});
