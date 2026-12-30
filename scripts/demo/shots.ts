// Takes every plugin screenshot from the demo bb: node scripts/demo/shots.ts [plugin-id…]
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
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
  headless: true, viewport: { width: 1280, height: 800 }, deviceScaleFactor: 2, colorScheme: "light", locale: "en-GB", timezoneId: "UTC",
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
  await page.locator(`a[aria-label="Open ${title}"], a[aria-label^="Open ${title} ("]`).first().click();
  await settle(3500);
}

/** The command line of the demo bb. */
const bb = (...args: string[]) => void execFileSync("bash", ["-c", '. "$0/env.sh"; "${clean[@]}" "$0/bin/bb" "$@"', demo, ...args]);

const all = readdirSync(join(root, "plugins")).filter((id) => existsSync(join(root, "plugins", id, "package.json")));
/** A plugin of the store is pictured alone, as a stranger gets it: no rows, dots or menu items of the others. */
const inStore = (id: string) => existsSync(join(root, "plugins", id, "PLUGIN_OVERVIEW.md")) && id !== "reply-forms";
let enabled = new Set(all);
function enableOnly(ids: string[]) {
  for (const id of all) if (ids.includes(id) !== enabled.has(id)) bb("plugin", ids.includes(id) ? "enable" : "disable", id);
  enabled = new Set(ids);
}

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
    await page.getByRole("button", { name: "Task", exact: true }).first().click();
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
    await page.getByRole("button", { name: "Note: acme-web", exact: true }).click();
    await settle(800);
    await page.keyboard.press("ControlOrMeta+A");
    await page.keyboard.type("Release on Thursday, before noon.\nBefore that, try a payment with the test card.\nMockups: the “Cart” folder.");
    await settle();
    await shoot("project-notes", "note", { x: 0, y: 0, width: 760, height: 420 });
  },
  "running-now": async () => {
    await home();
    // A stand-in for tests a thread runs: the card finds it by the thread id in its environment.
    const id = await page.locator('a[aria-label="Open Dark theme in the profile"]').getAttribute("data-sidebar-thread-id");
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
    await page.locator(`a[aria-label="Open Guest cart"]`).click({ button: "right", position: { x: 90, y: 14 } });
    await page.getByRole("menu").waitFor();
    await settle(800);
    await shoot("force-click", "menu", { x: 0, y: 0, width: 760, height: 540 });
  },
  "new-subthread": async () => {
    await home();
    const row = page.locator(`a[aria-label="Open Guest cart"]`);
    await row.hover();
    const at = await page.locator("a[data-sidebar-thread-id]").evaluateAll((rows) => rows.findIndex((each) => each.getAttribute("aria-label") === "Open Guest cart"));
    const button = page.getByRole("button", { name: "New subthread", exact: true }).nth(at);
    await button.hover();
    await settle(1200);
    await shoot("new-subthread", "row", { x: 0, y: 0, width: 640, height: 400 });
    await button.click();
    await settle(2000);
    await page.keyboard.press("Meta+A");
    await page.keyboard.press("Backspace");
    await page.keyboard.type("Check that the cart survives a browser restart");
    await settle(800);
    await shoot("new-subthread", "dialog");
  },
  "security-watch": async () => {
    await page.setViewportSize({ width: 1280, height: 1000 });
    await page.goto(`${base}/plugins/automations/automations`);
    await page.getByText("Security check", { exact: true }).first().click();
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
    await thread("Guest cart");
    await shoot("reply-forms", "questions");
    await page.setViewportSize({ width: 1280, height: 800 });
  },
  "small-input": async () => {
    const field = page.locator("[data-promptbox] .ProseMirror:visible").first();
    bb("plugin", "config", "small-input", "set", "oneLine", "true");
    const reviewers = [
      { provider: "codex", model: "gpt-6-sol", level: "xhigh", name: "GPT-6-Sol" },
      { provider: "acp-demo", model: "acp-default", level: "high", name: "Demo agent" },
    ];
    bb("plugin", "config", "small-input", "set", "reviewers", JSON.stringify(reviewers));
    const windows = [{ label: "Weekly limit", kind: "weekly", usedPercent: 60, resetsAt: new Date(Date.now() + 3 * 24 * 3600_000).toISOString() }];
    await page.route("**/system/usage-limits*", (route) => route.fulfill({ json: { "claude-code": { status: "ok", accountEmail: null, planLabel: null, windows } } }));
    try {
      await thread("Faster search");
      await field.click();
      await page.keyboard.press("Meta+A");
      await page.keyboard.press("Backspace");
      await page.keyboard.type("Compare it with the last benchmark");
      await page.locator(".composer-ai [data-level]:visible").waitFor();
      await page.locator(".composer-ai > button:visible").click();
      await page.locator(".composer-ai-models:visible").waitFor();
      await page.mouse.move(1270, 790);
      await settle(700);
      await shoot("small-input", "one-line");
      await page.keyboard.press("Escape");
      // A draft left behind changes the name of the thread's row.
      await field.click();
      await page.keyboard.press("Meta+A");
      await page.keyboard.press("Backspace");
      await settle();
    } finally {
      bb("plugin", "config", "small-input", "set", "oneLine", "false");
      bb("plugin", "config", "small-input", "set", "reviewers", "");
      await page.unroute("**/system/usage-limits*");
    }
    await thread("Orders report");
    const part = async (text: string[]) => {
      for (const [index, line] of text.entries()) {
        if (index > 0) await page.keyboard.press("Shift+Enter");
        await page.keyboard.type(line);
      }
      await settle(700);
      const box = (await page.locator("[data-promptbox]:visible").first().boundingBox())!;
      await guard("small-input/lines");
      const clip = { x: box.x - 16, y: box.y - 16, width: box.width + 32, height: box.height + 50 };
      return `<img width="${clip.width}" src="data:image/png;base64,${(await page.screenshot({ clip, animations: "disabled" })).toString("base64")}">`;
    };
    await field.click();
    const one = await part(["Add refunds to the report"]);
    const three = await part([" and discounts.", "A total for each day,", "and the sum of the week at the end."]);
    await page.keyboard.press("Meta+A");
    await page.keyboard.press("Backspace");
    await settle(700);
    await page.setContent(`<!doctype html><meta charset="utf-8"><style>body{margin:0;padding:20px;display:inline-grid;gap:12px;background:#fff}</style>${one}${three}`);
    await settle(500);
    const all = (await page.locator("body").boundingBox())!;
    await shoot("small-input", "lines", { x: 0, y: 0, width: all.width, height: all.height });
  },
  "codex-limits": async () => {
    await page.setViewportSize({ width: 1280, height: 640 });
    await thread("Price filter");
    await page.locator("[data-codex-limit-note]:visible").first().waitFor();
    await page.mouse.move(1270, 10);
    await shoot("codex-limits", "note");
    await page.setViewportSize({ width: 1280, height: 800 });
  },
  "mcp-sign-in": async () => {
    await thread("Faster search");
    await shoot("mcp-sign-in", "button");
  },
  "background-tasks": async () => {
    await page.setViewportSize({ width: 1600, height: 900 });
    await thread("Faster search");
    await page.locator('[data-bb-plugin="thread-list"]').getByText("Search benchmark, 20 runs").first().click();
    await settle(4000);
    // The tab is narrower than 760 px here, so the diagram starts folded.
    await page.getByRole("button", { name: /Command diagram/ }).click();
    await page.mouse.move(1590, 890);
    await settle(1200);
    await shoot("background-tasks", "task");
    await page.setViewportSize({ width: 1280, height: 800 });
  },
  "deep-progress": async () => {
    await home();
    await page.locator('a[aria-label="Open Import recipes from PDF"]').click({ button: "right" });
    await page.getByRole("menuitem", { name: /Deep Progress/ }).click();
    await page.locator(".dp-toggle").filter({ hasText: "Parse the tables" }).click();
    await page.mouse.move(1270, 790);
    await settle();
    await shoot("deep-progress", "tree");
    await page.getByRole("button", { name: "Readiness", exact: true }).click();
    const child = await page.locator('select[aria-label="Thread to review"] option', { hasText: "Parse the tables" }).getAttribute("value");
    await page.getByLabel("Thread to review").selectOption(child!);
    await page.getByText("Edited after this check").waitFor();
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
    await page.locator(`a[aria-label="Open Faster search"]`).click({ button: "right" });
    await page.getByRole("menuitem", { name: /Thread usage/ }).click();
    await settle(5000);
    await shoot("thread-usage", "timeline");
  },
  // A full-screen preview hides all of bb, so alone it does not read as the bb window: show both states side by side.
  "inline-vis-wide": async () => {
    const size = { width: 1040, height: 620 };
    await page.setViewportSize(size);
    await thread("Orders report");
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
      ${bbWindow(before, `left:${part(box.x - 8, size.width)};top:${part(box.y - 6, size.height)};width:${part(box.width + 16, size.width)};height:${part(box.height + 12, size.height)}`, "Preview in the reply", "A narrow column beside the sidebar and the field")}
      <div class="arrow">→</div>
      ${bbWindow(after, "inset:0;border-radius:0 0 12px 12px", "After Expand", "The preview fills the whole bb window")}`);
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
    if (!(await page.getByText("Release the guest cart").count()))
      for (const todo of ["Release the guest cart", "Answer the review on limits", "Call with the designer at 15:00"]) {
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
    await page.getByText("Release the guest cart").hover();
    await page.mouse.wheel(0, -3000);
    await settle();
    await shoot("today", "dashboard", { x: 0, y: 0, width: 1280, height: 1020 });
  },
};

const wanted = process.argv.slice(2);
try {
  await firstRun();
  const chosen = Object.entries(shots).filter(([plugin]) => wanted.length === 0 || wanted.includes(plugin));
  for (const [plugin, take] of chosen.sort(([a], [b]) => Number(inStore(a)) - Number(inStore(b)))) {
    // running-now offers to free the computer when it sees a game: that is about the real one, so it stays off elsewhere.
    enableOnly(inStore(plugin) ? [plugin] : all.filter((id) => id !== "running-now" || id === plugin));
    await take();
  }
} finally {
  enableOnly(all);
  await context.close();
}
