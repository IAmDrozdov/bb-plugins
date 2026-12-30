// A scripted ACP agent for screenshots: no model, no network. A word in the prompt picks the reply.
import { createInterface } from "node:readline";

type Message = { id?: number | string; method?: string; params?: Record<string, unknown>; result?: unknown };
const send = (message: object) => process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));

const QUESTIONS = `I have read the cart code. Two things are left to decide.

\`\`\`questions
${JSON.stringify({
  title: "Guest cart: where to keep it",
  locale: "en",
  questions: [
    {
      id: "Q1",
      title: "Where does a guest's cart live",
      body: "This decides whether a guest sees the cart on another device.",
      options: [
        { id: "A", label: "In a cookie", detail: "No new table. One browser only.", recommended: true },
        { id: "B", label: "In the database", detail: "Works everywhere. Old carts need a cleanup." },
      ],
    },
    {
      id: "Q2",
      title: "What happens to the cart after sign-in",
      options: [
        { id: "A", label: "Merge", detail: "The guest's items join the saved ones.", recommended: true },
        { id: "B", label: "Replace", detail: "Only the guest's cart stays." },
      ],
    },
  ],
})}
\`\`\``;

const BARS = [["Mon", 42], ["Tue", 58], ["Wed", 71], ["Thu", 64], ["Fri", 93]] as const;
const CHART = `Orders this week:

\`\`\`inline-vis
<!doctype html><html><head><meta charset="utf-8"><title>Orders this week</title><style>
body{font:15px -apple-system,sans-serif;margin:0;padding:24px;color:#1d1d1f;background:#fff}
h1{font-size:22px;margin:0 0 4px}p{margin:0 0 20px;color:#6e6e73}
.r{display:flex;align-items:center;gap:12px;margin:10px 0}.r b{width:36px;font-weight:500}
.b{height:26px;border-radius:8px;background:linear-gradient(90deg,#0a84ff,#64d2ff)}
</style></head><body><h1>Orders this week</h1><p>Friday brought the most: 93 orders.</p>
${BARS.map(([day, n]) => `<div class="r"><b>${day}</b><div class="b" style="width:${n}%"></div>${n}</div>`).join("\n")}
</body></html>
\`\`\``;

async function prompt(id: Message["id"], sessionId: string, text: string) {
  const say = (reply: string) =>
    send({ method: "session/update", params: { sessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: reply } } } });
  if (/Update the dependencies/.test(text)) return send({ id, error: { code: -32000, message: "Demo: the build failed" } });
  if (/ingredient tables/.test(text)) {
    send({ method: "session/update", params: { sessionId, update: {
      sessionUpdate: "tool_call", toolCallId: "check_parser", kind: "execute", title: "npm test",
      status: "completed", rawInput: { command: "npm test" }, rawOutput: { exitCode: 0 },
      content: [{ type: "content", content: { type: "text", text: "8 tests passed" } }],
    } } });
    // An edit after the test run: Deep Progress marks the check as older than the code.
    send({ method: "session/update", params: { sessionId, update: {
      sessionUpdate: "tool_call", toolCallId: "edit_units", kind: "edit", title: "Edit units.ts", status: "completed",
      content: [{ type: "diff", path: "src/import/units.ts", oldText: "export const units = [];\n", newText: "export const units = [\"g\", \"ml\", \"tbsp\"];\n" }],
    } } });
    const steps = ["Find the headers of the tables in the PDF", "Bring units and portions to one form", "Add tests for fractional amounts", "Check the import on three recipes"];
    const entries = steps.map((content, i) => ({
      content, priority: "medium", status: i < 2 ? "completed" : i === 2 ? "in_progress" : "pending",
    }));
    send({ method: "session/update", params: { sessionId, update: { sessionUpdate: "plan", entries } } });
    say("Found three tables and brought the units to one form. Now checking fractional amounts.");
    await wait(60 * 60_000);
  } else if (/dark theme/.test(text)) {
    say("Running the tests to see what fails.");
    await wait(60 * 60_000);
  } else if (/card payments/.test(text)) {
    const toolCall = { toolCallId: "call_1", title: "npm install stripe", kind: "execute", status: "pending", rawInput: { command: "npm install stripe" } };
    send({ method: "session/update", params: { sessionId, update: { sessionUpdate: "tool_call", ...toolCall } } });
    send({ id: "ask_1", method: "session/request_permission", params: { sessionId, toolCall, options: [
      { optionId: "yes", name: "Allow", kind: "allow_once" }, { optionId: "no", name: "Reject", kind: "reject_once" }] } });
    await wait(60 * 60_000);
  } else say(/cart for guests/.test(text) ? QUESTIONS : /report on this week/.test(text) ? CHART : /import of recipes/.test(text) ? "Reading the PDF works. The ingredient tables are left to check." : "Done. The tests pass, the changes are in the branch.");
  send({ id, result: { stopReason: "end_turn" } });
}

createInterface({ input: process.stdin }).on("line", (line) => {
  const { id, method, params } = JSON.parse(line) as Message;
  if (method === undefined) return;
  if (method === "initialize")
    send({ id, result: { protocolVersion: 1, agentCapabilities: { loadSession: false, promptCapabilities: {} }, authMethods: [] } });
  else if (method === "session/new") send({ id, result: { sessionId: `demo_${Date.now()}` } });
  else if (method === "session/prompt") {
    const blocks = (params?.prompt ?? []) as { text?: string }[];
    void prompt(id, String(params?.sessionId), blocks.map((block) => block.text ?? "").join("\n"));
  } else if (id !== undefined) send({ id, result: {} });
});
