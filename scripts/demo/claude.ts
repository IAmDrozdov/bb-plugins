// Stands in for the Claude Code CLI on the demo bb: one scripted turn, no model, no sign-in.
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { createInterface } from "node:readline";

const args = process.argv.slice(2);
if (args.includes("--version")) { console.log("2.1.353 (Claude Code)"); process.exit(0); }
if (args[0] === "auth") { console.log(JSON.stringify({ loggedIn: true, authMethod: "claude.ai", email: "demo@example.com", subscriptionType: "max" })); process.exit(0); }
if (args[0] === "mcp") { console.log("tracker:\n  Status: ! Needs authentication\n  Type: http\n  URL: https://mcp.example.com"); process.exit(0); }
const flag = (name: string) => { const at = args.findIndex((arg) => arg === name || arg.startsWith(`${name}=`)); return at < 0 ? undefined : args[at]!.includes("=") ? args[at]!.split("=")[1] : args[at + 1]; };
const debug = process.env.BB_DEMO_LOG;
const log = (text: string) => debug && appendFileSync(debug, `${text}\n`);
log(`args ${JSON.stringify(args)}`);

const session = flag("--session-id") ?? flag("--resume") ?? randomUUID();
const model = "claude-opus-5-5";
const send = (message: object) => { const line = JSON.stringify({ session_id: session, uuid: randomUUID(), ...message }); log(`> ${line}`); process.stdout.write(`${line}\n`); };
const slug = process.cwd().replace(/[^a-zA-Z0-9]/g, "-");
const journal = `${process.env.CLAUDE_CONFIG_DIR}/projects/${slug}`;
const tasks = `/private/tmp/claude-${process.getuid!()}/${slug}/${session}/tasks`;

/** Adds a line to the session journal `thread-usage` reads, `at` seconds from now: it skips lines older than the thread. */
function record(at: number, type: "user" | "assistant", message: object) {
  mkdirSync(journal, { recursive: true });
  const row = { type, sessionId: session, uuid: randomUUID(), timestamp: new Date(Date.now() + at * 1000).toISOString(), cwd: process.cwd(), message };
  appendFileSync(`${journal}/${session}.jsonl`, `${JSON.stringify(type === "assistant" ? { ...row, requestId: `req_${randomUUID().slice(0, 8)}` } : row)}\n`);
}
const usage = (fresh: number, read: number, write: number, output: number) => ({ input_tokens: fresh, cache_read_input_tokens: read, cache_creation_input_tokens: write, output_tokens: output });
const assistant = (content: object[]) => ({ id: `msg_${randomUUID().slice(0, 8)}`, type: "message", role: "assistant", model, content, stop_reason: null, usage: usage(120, 18_400, 2_100, 340) });

async function turn() {
  send({ type: "system", subtype: "init", apiKeySource: "none", claude_code_version: "2.1.353", cwd: process.cwd(), tools: ["Bash", "Read", "Edit", "Agent"], mcp_servers: [{ name: "tracker", status: "needs-auth" }], model, permissionMode: "default", slash_commands: [], output_style: "default", skills: [], plugins: [] });
  const task = "b7k2demo1", call = "toolu_demo_1", output = `${tasks}/${task}.output`;
  const command = "node bench/search.js --runs 20 > bench/search.log 2>&1";
  const steps: [number, string][] = [[4, "Read"], [9, "Read"], [17, "Edit"], [23, "Bash"], [38, "Edit"], [45, "Bash"]];
  record(1, "user", { role: "user", content: "start" });
  steps.forEach(([at, name], index) => record(at, "assistant", { ...assistant([{ type: "tool_use", id: `toolu_${index}`, name, input: {} }]), usage: usage(90 + index * 30, 16_000 + index * 5_200, 1_800 + index * 350, 260 + index * 140) }));
  mkdirSync(tasks, { recursive: true });
  mkdirSync("bench", { recursive: true });
  writeFileSync("bench/search.js", "// Measures the product search: p50 and p95 over N runs.\nimport { search } from \"../src/search.js\";\n\nconst runs = Number(process.argv[3] ?? 20);\nfor (let run = 1; run <= runs; run++) {\n  const started = performance.now();\n  await search(\"blue kettle\");\n  console.log(`run ${run}: ${(performance.now() - started).toFixed(1)} ms`);\n}\n");
  writeFileSync("bench/search.log", Array.from({ length: 7 }, (_, run) => `run ${run + 1}: ${(38 + ((run * 7) % 11)).toFixed(1)} ms`).join("\n") + "\n");
  writeFileSync(output, "");
  send({ type: "assistant", parent_tool_use_id: null, message: assistant([{ type: "text", text: "I am running the search benchmark in the background and looking at the indexes meanwhile." }, { type: "tool_use", id: call, name: "Bash", input: { command, description: "Search benchmark, 20 runs", run_in_background: true } }]) });
  send({ type: "system", subtype: "task_started", task_id: task, tool_use_id: call, description: "Search benchmark, 20 runs", task_type: "local_bash", is_backgrounded: true });
  const text = `Command running in background with ID: ${task}. Output is being written to: ${output}. You will be notified when it completes.`;
  send({ type: "user", parent_tool_use_id: null, message: { role: "user", content: [{ type: "tool_result", tool_use_id: call, content: text }] }, tool_use_result: { stdout: "", stderr: "", interrupted: false, backgroundTaskId: task } });
  send({ type: "system", subtype: "background_tasks_changed", tasks: [{ task_id: task, task_type: "local_bash", description: "Search benchmark, 20 runs" }] });
  send({ type: "assistant", parent_tool_use_id: null, message: assistant([{ type: "text", text: "The benchmark is running. There is an index on the product name, none on the brand: I will add it once I see the numbers." }]) });
  send({ type: "result", subtype: "success", is_error: false, duration_ms: 50_000, duration_api_ms: 41_000, num_turns: 3, result: "The benchmark is running.", stop_reason: "end_turn", total_cost_usd: 0, usage: usage(690, 174_000, 16_000, 3_600), modelUsage: {}, permission_denials: [] });
}

createInterface({ input: process.stdin }).on("line", (line) => {
  log(`< ${line.slice(0, 400)}`);
  const message = JSON.parse(line) as { type: string; request_id?: string; request?: { subtype: string } };
  if (message.type === "control_request") {
    const response = message.request?.subtype === "initialize"
      ? { commands: [], agents: [], output_style: "default", available_output_styles: ["default"], models: [{ value: model, displayName: "Opus 5.5", description: "Demo" }], account: { email: "demo@example.com" }, claude_code_version: "2.1.353" }
      : message.request?.subtype === "mcp_status" ? { mcpServers: [{ name: "tracker", status: "needs-auth" }] } : {};
    const reply = JSON.stringify({ type: "control_response", response: { subtype: "success", request_id: message.request_id, response } });
    log(`> ${reply}`);
    process.stdout.write(`${reply}\n`);
  } else if (message.type === "user") void turn();
});
