// A scripted ACP agent for screenshots: no model, no network. A word in the prompt picks the reply.
import { createInterface } from "node:readline";

type Message = { id?: number | string; method?: string; params?: Record<string, unknown>; result?: unknown };
const send = (message: object) => process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));

const QUESTIONS = `Прочитал код корзины. Осталось решить две вещи.

\`\`\`questions
${JSON.stringify({
  title: "Корзина: где хранить",
  locale: "ru",
  questions: [
    {
      id: "Q1",
      title: "Где живёт корзина гостя",
      body: "От этого зависит, увидит ли гость корзину на другом устройстве.",
      options: [
        { id: "A", label: "В cookie", detail: "Без новой таблицы. Только в одном браузере.", recommended: true },
        { id: "B", label: "В базе", detail: "Работает везде. Нужна очистка старых корзин." },
      ],
    },
    {
      id: "Q2",
      title: "Что делать с корзиной после входа",
      options: [
        { id: "A", label: "Объединить", detail: "Товары гостя добавятся к сохранённым.", recommended: true },
        { id: "B", label: "Заменить", detail: "Останется только корзина гостя." },
      ],
    },
  ],
})}
\`\`\``;

const BARS = [["Пн", 42], ["Вт", 58], ["Ср", 71], ["Чт", 64], ["Пт", 93]] as const;
const CHART = `Заказы за неделю:

\`\`\`inline-vis
<!doctype html><html><head><meta charset="utf-8"><title>Заказы за неделю</title><style>
body{font:15px -apple-system,sans-serif;margin:0;padding:24px;color:#1d1d1f;background:#fff}
h1{font-size:22px;margin:0 0 4px}p{margin:0 0 20px;color:#6e6e73}
.r{display:flex;align-items:center;gap:12px;margin:10px 0}.r b{width:28px;font-weight:500}
.b{height:26px;border-radius:8px;background:linear-gradient(90deg,#0a84ff,#64d2ff)}
</style></head><body><h1>Заказы за неделю</h1><p>Пятница дала больше всех: 93 заказа.</p>
${BARS.map(([day, n]) => `<div class="r"><b>${day}</b><div class="b" style="width:${n}%"></div>${n}</div>`).join("\n")}
</body></html>
\`\`\``;

async function prompt(id: Message["id"], sessionId: string, text: string) {
  const say = (reply: string) =>
    send({ method: "session/update", params: { sessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: reply } } } });
  if (/зависимости/.test(text)) return send({ id, error: { code: -32000, message: "Demo: the build failed" } });
  if (/таблицы/.test(text)) {
    send({ method: "session/update", params: { sessionId, update: {
      sessionUpdate: "tool_call", toolCallId: "check_parser", kind: "execute", title: "npm test",
      status: "completed", rawInput: { command: "npm test" }, rawOutput: { exitCode: 0 },
      content: [{ type: "content", content: { type: "text", text: "8 tests passed" } }],
    } } });
    // An edit after the test run: Deep Progress marks the check as older than the code.
    send({ method: "session/update", params: { sessionId, update: {
      sessionUpdate: "tool_call", toolCallId: "edit_units", kind: "edit", title: "Edit units.ts", status: "completed",
      content: [{ type: "diff", path: "src/import/units.ts", oldText: "export const units = [];\n", newText: "export const units = [\"г\", \"мл\", \"ст. л.\"];\n" }],
    } } });
    const steps = ["Найти заголовки таблиц в PDF", "Привести единицы измерения и порции к одному виду", "Добавить тесты на дробные количества", "Прогнать импорт на трёх рецептах"];
    const entries = steps.map((content, i) => ({
      content, priority: "medium", status: i < 2 ? "completed" : i === 2 ? "in_progress" : "pending",
    }));
    send({ method: "session/update", params: { sessionId, update: { sessionUpdate: "plan", entries } } });
    say("Нашёл три таблицы и привёл единицы к одному виду. Теперь проверяю дробные количества.");
    await wait(60 * 60_000);
  } else if (/тёмную тему/.test(text)) {
    say("Запускаю тесты и смотрю, что упало.");
    await wait(60 * 60_000);
  } else if (/оплату/.test(text)) {
    const toolCall = { toolCallId: "call_1", title: "npm install stripe", kind: "execute", status: "pending", rawInput: { command: "npm install stripe" } };
    send({ method: "session/update", params: { sessionId, update: { sessionUpdate: "tool_call", ...toolCall } } });
    send({ id: "ask_1", method: "session/request_permission", params: { sessionId, toolCall, options: [
      { optionId: "yes", name: "Allow", kind: "allow_once" }, { optionId: "no", name: "Reject", kind: "reject_once" }] } });
    await wait(60 * 60_000);
  } else say(/корзину/.test(text) ? QUESTIONS : /отчёт/.test(text) ? CHART : /импорт рецептов/.test(text) ? "Чтение PDF готово. Осталось проверить таблицы ингредиентов." : "Готово. Тесты проходят, изменения в ветке.");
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
