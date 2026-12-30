// Takes every plugin screenshot from the demo bb: node scripts/demo/shots.ts [plugin-id…]
import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import type { Page } from "playwright";

const root = resolve(import.meta.dirname, "../..");
const demo = process.env.BB_DEMO_DIR ?? "/tmp/bb-demo";
const base = "http://127.0.0.1:48886";
const globalModules = execFileSync("npm", ["root", "-g"], { encoding: "utf8" }).trim();
const { chromium } = createRequire(`${globalModules}/`)("playwright") as typeof import("playwright");
const privateFolder = execFileSync("git", ["-C", root, "config", "--path", "--get", "bb-plugins.private"], { encoding: "utf8" }).trim();
const privateWords = readFileSync(join(privateFolder, "words.txt"), "utf8").split("\n").filter(Boolean).map((word) => new RegExp(word, "i"));

const context = await chromium.launchPersistentContext(join(demo, "chrome"), {
  headless: true, viewport: { width: 1280, height: 800 }, deviceScaleFactor: 2, colorScheme: "light", locale: "ru-RU", timezoneId: "UTC",
  args: ["--use-mock-keychain", "--password-store=basic"],
});
const page = context.pages()[0] ?? (await context.newPage());

/** Refuses a frame when anything on the page, text or attribute, matches a private word. */
async function guard(what: string) {
  const texts = await Promise.all(page.frames().map((frame) => frame.content().catch(() => "")))
    .then((pages) => pages.map((text) => text.replace(/<(script|style)[\s\S]*?<\/\1>|data:image\/png;base64,[^"]*/g, "")));
  const hit = privateWords.find((word) => texts.some((text) => word.test(text)));
  if (hit) throw new Error(`${what}: the page shows a private word (${hit}); no frame taken`);
}
async function shoot(plugin: string, name: string, clip?: { x: number; y: number; width: number; height: number }) {
  await guard(`${plugin}/${name}`);
  const path = join(root, "plugins", plugin, "screenshots", `${name}.png`);
  mkdirSync(dirname(path), { recursive: true });
  await page.screenshot({ path, clip, animations: "disabled" });
  console.log(`${plugin}/${name}.png`);
}
/** The page as it is now, for a picture made of several frames. */
async function frame(what: string) {
  await guard(what);
  return `data:image/png;base64,${(await page.screenshot({ animations: "disabled" })).toString("base64")}`;
}
const settle = (ms = 1500) => page.waitForTimeout(ms);
async function home() {
  await page.goto(base);
  await page.locator('[data-bb-plugin="thread-list"]').or(page.getByRole("button", { name: /^Continue/ })).first().waitFor();
  await settle(2500);
}
async function thread(title: string) {
  await home();
  await page.locator(`a[aria-label="Open ${title}"]`).click();
  await settle(3500);
}

/** The command line of the demo bb. */
const bb = (...args: string[]) => void execFileSync("bash", ["-c", '. "$0/env.sh"; "${clean[@]}" "$0/bin/bb" "$@"', demo, ...args]);

/** The first run offers repositories it finds, already ticked: untick everything. */
async function firstRun() {
  await home();
  for (let step = 0; step < 4 && !(await page.locator('[data-bb-plugin="thread-list"]').count()); step++) {
    const boxes = page.getByRole("checkbox");
    for (let index = (await boxes.count()) - 1; index >= 0; index--)
      if ((await boxes.nth(index).getAttribute("aria-checked")) === "true") await boxes.nth(index).click();
    await page.getByRole("button", { name: /^(Continue|Start using bb)/ }).last().click();
    await settle(2500);
  }
}

const shots: Record<string, () => Promise<void>> = {
  "start-presets": async () => {
    await home();
    await page.getByRole("button", { name: "Задача", exact: true }).first().click();
    await settle(2500);
    await page.mouse.move(1270, 790);
    await shoot("start-presets", "home", { x: 0, y: 0, width: 1280, height: 720 });
    await page.getByRole("button", { name: "Что значат значки", exact: true }).click();
    await settle();
    await shoot("start-presets", "legend", { x: 0, y: 200, width: 320, height: 600 });
  },
  "project-notes": async () => {
    await home();
    await page.getByText("acme-web", { exact: true }).first().hover();
    await page.getByRole("button", { name: "Заметка: acme-web", exact: true }).click();
    await settle(800);
    await page.keyboard.press("ControlOrMeta+A");
    await page.keyboard.type("Релиз в четверг, до 12:00.\nПеред выкладкой проверить оплату на тестовой карте.\nМакеты: папка «Корзина».");
    await settle();
    await shoot("project-notes", "note", { x: 0, y: 0, width: 760, height: 420 });
  },
  "running-now": async () => {
    await home();
    // A stand-in for tests a thread runs: the card finds it by the thread id in its environment.
    const id = await page.locator('a[aria-label="Open Тёмная тема в профиле"]').getAttribute("data-sidebar-thread-id");
    const script = join(demo, "work", "unit-tests.js");
    writeFileSync(script, "const end = Date.now() + 60_000; while (Date.now() < end);");
    const tests = spawn(process.execPath, [script], { env: { BB_THREAD_ID: id ?? "" }, stdio: "ignore" });
    try {
      await page.getByRole("button", { name: "Сейчас работает", exact: true }).click();
      await settle(7000);
      await page.locator("[data-running-now] [data-unfold]").first().click();
      await settle(1000);
      await page.mouse.move(1270, 10);
      await shoot("running-now", "card", { x: 0, y: 200, width: 320, height: 600 });
    } finally {
      tests.kill("SIGKILL");
    }
  },
  // No program can press a trackpad harder: a right click opens the same menu in the same place.
  "force-click": async () => {
    await home();
    await page.locator(`a[aria-label="Open Корзина гостя"]`).click({ button: "right", position: { x: 90, y: 14 } });
    await page.getByRole("menu").waitFor();
    await settle(800);
    await shoot("force-click", "menu", { x: 0, y: 60, width: 420, height: 580 });
  },
  "new-subthread": async () => {
    await home();
    const row = page.locator(`a[aria-label="Open Корзина гостя"]`);
    await row.hover();
    await settle(800);
    await shoot("new-subthread", "row", { x: 0, y: 60, width: 320, height: 380 });
    await page.getByRole("button", { name: "New subthread", exact: true }).nth(2).click();
    await settle(2000);
    await page.keyboard.type("Проверь, что корзина переживает перезапуск браузера");
    await settle(800);
    await shoot("new-subthread", "dialog");
  },
  "security-watch": async () => {
    await page.setViewportSize({ width: 1280, height: 1000 });
    await page.goto(`${base}/plugins/automations/automations`);
    await page.getByText("Проверка безопасности", { exact: true }).first().click();
    await page.getByText("Нужно твоё решение").first().waitFor();
    await settle(2500);
    await shoot("security-watch", "run");
    await page.goto(`${base}/settings/plugins/security-watch`);
    await page.getByText("Что делать с находками").first().waitFor();
    await settle(2000);
    await shoot("security-watch", "settings");
    await page.setViewportSize({ width: 1280, height: 800 });
  },
  "reply-forms": async () => {
    await page.setViewportSize({ width: 1280, height: 1080 });
    await thread("Корзина гостя");
    await shoot("reply-forms", "questions");
    await page.setViewportSize({ width: 1280, height: 800 });
  },
  "composer-fold": async () => {
    await thread("Отчёт по заказам");
    const part = async () => {
      await settle(700);
      const box = (await page.locator("[data-follow-up-composer]:visible").first().boundingBox())!;
      await guard("composer-fold/fold");
      const clip = { x: box.x - 16, y: box.y - 16, width: box.width + 32, height: box.height + 32 };
      return `<img width="${clip.width}" src="data:image/png;base64,${(await page.screenshot({ clip, animations: "disabled" })).toString("base64")}">`;
    };
    const folded = await part();
    await page.keyboard.type("Добавь в отчёт возвраты");
    const open = await part();
    await page.keyboard.press("Meta+A");
    await page.keyboard.press("Backspace");
    await settle(700);
    await page.setContent(`<!doctype html><meta charset="utf-8"><style>body{margin:0;padding:20px;display:inline-grid;gap:12px;background:#fff}</style>${folded}${open}`);
    await settle(500);
    const all = (await page.locator("body").boundingBox())!;
    await shoot("composer-fold", "fold", { x: 0, y: 0, width: all.width, height: all.height });
  },
  "composer-lines": async () => {
    const field = page.locator("[data-promptbox] .ProseMirror:visible").first();
    bb("plugin", "config", "composer-lines", "set", "oneLine", "true");
    const reviewers = [
      { provider: "codex", model: "gpt-6-sol", level: "xhigh", name: "GPT-6-Sol" },
      { provider: "acp-demo", model: "acp-default", level: "high", name: "Demo agent" },
    ];
    bb("plugin", "config", "composer-lines", "set", "reviewers", JSON.stringify(reviewers));
    const windows = [{ label: "Weekly limit", kind: "weekly", usedPercent: 60, resetsAt: new Date(Date.now() + 3 * 24 * 3600_000).toISOString() }];
    await page.route("**/system/usage-limits*", (route) => route.fulfill({ json: { "claude-code": { status: "ok", accountEmail: null, planLabel: null, windows } } }));
    try {
      await thread("Ускорить поиск");
      await field.click();
      await page.keyboard.type("Сравни с прошлым замером");
      await page.locator(".composer-ai [data-level]:visible").waitFor();
      await page.locator(".composer-ai > button:visible").click();
      await page.locator(".composer-ai-models:visible").click();
      await page.mouse.move(1270, 790);
      await settle(700);
      await shoot("composer-lines", "one-line");
      await page.keyboard.press("Escape");
      await page.keyboard.press("Escape");
      await page.keyboard.press("Meta+A");
      await page.keyboard.press("Backspace");
    } finally {
      bb("plugin", "config", "composer-lines", "set", "oneLine", "false");
      bb("plugin", "config", "composer-lines", "set", "reviewers", "");
      await page.unroute("**/system/usage-limits*");
    }
    await thread("Отчёт по заказам");
    const part = async (text: string[]) => {
      for (const [index, line] of text.entries()) {
        if (index > 0) await page.keyboard.press("Shift+Enter");
        await page.keyboard.type(line);
      }
      await settle(700);
      const box = (await page.locator("[data-promptbox]:visible").first().boundingBox())!;
      await guard("composer-lines/lines");
      const clip = { x: box.x - 16, y: box.y - 16, width: box.width + 32, height: box.height + 50 };
      return `<img width="${clip.width}" src="data:image/png;base64,${(await page.screenshot({ clip, animations: "disabled" })).toString("base64")}">`;
    };
    await field.click();
    const one = await part(["Добавь в отчёт возвраты"]);
    const three = await part([" и скидки.", "Итог по дням,", "а в конце сумма за неделю."]);
    await page.keyboard.press("Meta+A");
    await page.keyboard.press("Backspace");
    await settle(700);
    await page.setContent(`<!doctype html><meta charset="utf-8"><style>body{margin:0;padding:20px;display:inline-grid;gap:12px;background:#fff}</style>${one}${three}`);
    await settle(500);
    const all = (await page.locator("body").boundingBox())!;
    await shoot("composer-lines", "lines", { x: 0, y: 0, width: all.width, height: all.height });
  },
  "codex-limits": async () => {
    await thread("Фильтр по цене");
    const box = (await page.locator("[data-codex-limit-note]:visible").first().boundingBox())!;
    await shoot("codex-limits", "note", { x: box.x - 8, y: box.y - 5, width: box.width + 16, height: box.height + 13 });
  },
  "mcp-sign-in": async () => {
    await thread("Ускорить поиск");
    await shoot("mcp-sign-in", "button");
  },
  "background-tasks": async () => {
    await page.setViewportSize({ width: 1600, height: 900 });
    await thread("Ускорить поиск");
    await page.locator('[data-bb-plugin="thread-list"]').getByText("Замер поиска, 20 прогонов").first().click();
    await settle(4000);
    await shoot("background-tasks", "task");
    await page.setViewportSize({ width: 1280, height: 800 });
  },
  "deep-progress": async () => {
    await home();
    await page.locator('a[aria-label="Open Импорт рецептов из PDF"]').click({ button: "right" });
    await page.getByRole("menuitem", { name: /Deep Progress/ }).click();
    await page.locator(".dp-toggle").filter({ hasText: "Разобрать таблицы" }).click();
    await page.mouse.move(1270, 790);
    await settle();
    await shoot("deep-progress", "tree");
    await page.getByRole("button", { name: "Готовность", exact:true }).click();
    const child = await page.locator('select[aria-label="Тред для разбора"] option', { hasText: "Разобрать таблицы" }).getAttribute("value");
    await page.getByLabel("Тред для разбора").selectOption(child!);
    await page.getByText("После проверки были правки").waitFor();
    await page.mouse.move(1270, 790);
    await settle();
    // The end of the tab: the request's last points, the agent's plan, the log facts and the forecast.
    await page.locator(".dp-window").evaluate((el) => (el.scrollTop = el.scrollHeight));
    await settle(800);
    await shoot("deep-progress", "readiness");
    await page.keyboard.press("Escape");
  },
  "thread-usage": async () => {
    await home();
    await page.locator(`a[aria-label="Open Ускорить поиск"]`).click({ button: "right" });
    await page.getByRole("menuitem", { name: /Thread usage/ }).click();
    await settle(5000);
    await shoot("thread-usage", "timeline");
  },
  // A full-screen preview hides all of bb, so alone it does not read as the bb window: show both states side by side.
  "inline-vis-wide": async () => {
    const size = { width: 1040, height: 620 };
    await page.setViewportSize(size);
    await thread("Отчёт по заказам");
    const box = (await page.locator("iframe").first().boundingBox())!;
    const before = await frame("inline-vis-wide/expand");
    await page.getByRole("button", { name: "Expand HTML preview" }).click();
    await settle();
    const after = await frame("inline-vis-wide/expand");
    const part = (value: number, whole: number) => `${(value / whole) * 100}%`;
    const bbWindow = (picture: string, mark: string, title: string, text: string) =>
      `<section><h2>${title}</h2><p>${text}</p><div class="window"><header><i></i><i></i><i></i><b>bb</b></header>
       <div class="screen"><img src="${picture}"><span style="${mark}"></span></div></div></section>`;
    await page.setViewportSize({ width: 1600, height: 600 });
    await page.setContent(`<!doctype html><meta charset="utf-8"><style>
      body{margin:0;padding:36px 44px 48px;box-sizing:border-box;height:600px;display:flex;gap:26px;align-items:center;background:#f5f5f7;font:17px -apple-system,sans-serif;color:#1d1d1f}
      section{flex:1}h2{font-size:24px;margin:0 0 4px}p{margin:0 0 18px;color:#6e6e73}
      .window{border-radius:12px;overflow:hidden;box-shadow:0 0 0 1px #0002,0 18px 44px #0003;background:#fff}
      header{height:30px;display:flex;align-items:center;gap:8px;padding:0 13px;background:#e8e8ed;position:relative}
      header i{width:12px;height:12px;border-radius:50%;background:#ff5f57}header i+i{background:#febc2e}header i+i+i{background:#28c840}
      header b{position:absolute;left:0;right:0;text-align:center;font-size:14px;font-weight:600}
      .screen{position:relative}.screen img{display:block;width:100%}
      .screen span{position:absolute;box-sizing:border-box;border:4px solid #0a84ff;border-radius:10px}
      .arrow{font-size:46px;color:#0a84ff;margin-top:70px}</style>
      ${bbWindow(before, `left:${part(box.x - 8, size.width)};top:${part(box.y - 6, size.height)};width:${part(box.width + 16, size.width)};height:${part(box.height + 12, size.height)}`, "Превью в ответе", "Узкая колонка чата, рядом сайдбар и поле ввода")}
      <div class="arrow">→</div>
      ${bbWindow(after, "inset:0;border-radius:0 0 12px 12px", "Нажал Expand", "Превью заняло всё окно bb, сайдбар и чат скрыты")}`);
    await settle(500);
    await shoot("inline-vis-wide", "expand");
    await page.setViewportSize({ width: 1280, height: 800 });
  },
  today: async () => {
    await page.setViewportSize({ width: 1280, height: 1240 });
    await home();
    await page.getByRole("link", { name: /Dashboard/ }).or(page.getByRole("button", { name: /Dashboard/ })).first().click();
    await settle(3000);
    const field = page.getByPlaceholder(/задач/i).or(page.getByRole("textbox", { name: "Новая задача" })).first();
    if (!(await page.getByText("Выкатить корзину гостя").count()))
      for (const todo of ["Выкатить корзину гостя", "Ответить на ревью по лимитам", "Созвон с дизайнером в 15:00"]) {
        await field.fill(todo);
        await field.press("Enter");
        await settle(600);
      }
    const fold = async (name: string) => {
      const button = page.getByRole("button", { name: `Свернуть «${name}»` });
      if (await button.count()) await button.click();
    };
    await fold("Токены и лимиты");
    await fold("Система");
    await settle();
    await page.getByText("Выкатить корзину гостя").hover();
    await page.mouse.wheel(0, -3000);
    await settle();
    await shoot("today", "dashboard", { x: 0, y: 0, width: 1280, height: 1020 });
  },
};

const wanted = process.argv.slice(2);
try {
  await firstRun();
  for (const [plugin, take] of Object.entries(shots)) if (wanted.length === 0 || wanted.includes(plugin)) await take();
} finally {
  await context.close();
}
