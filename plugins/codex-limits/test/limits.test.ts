import { describe, expect, it } from "vitest";
import { blockOf, blockOfUsage } from "../limits";
import { textOf, when } from "../text";

const NOW = new Date(2030, 0, 15, 12, 0).getTime();
const HOUR = 3_600_000;
const session = { providerKey: "primary", label: "Current session", status: "blocked", resetsAtMs: NOW + 2 * HOUR };
const week = { providerKey: "secondary", label: "Weekly limit", status: "blocked", resetsAtMs: NOW + 50 * HOUR };

describe("blockOf", () => {
  it("takes the blocked window that opens last", () => {
    expect(blockOf([session], NOW)).toEqual({ window: "five-hour", resetsAt: session.resetsAtMs });
    expect(blockOf([week, session], NOW)).toEqual({ window: "weekly", resetsAt: week.resetsAtMs });
  });
  it("finds nothing when the plan has room, the reset is unknown or past, or the cap is on money", () => {
    expect(blockOf([], NOW)).toBeNull();
    expect(blockOf([{ ...session, status: "warning" }], NOW)).toBeNull();
    expect(blockOf([{ ...session, resetsAtMs: null }], NOW)).toBeNull();
    expect(blockOf([{ ...session, resetsAtMs: NOW - 1 }], NOW)).toBeNull();
    expect(blockOf([{ ...session, providerKey: "individual-limit", label: "Spend control" }], NOW)).toBeNull();
  });
});

describe("blockOfUsage", () => {
  const used = { kind: "five-hour", usedPercent: 100, resetsAt: new Date(NOW + HOUR).toISOString(), model: null };
  it("takes a window that is used up", () => {
    expect(blockOfUsage([used, { ...used, kind: "weekly", usedPercent: 16 }], NOW)).toEqual({ window: "five-hour", resetsAt: NOW + HOUR });
    expect(blockOfUsage([{ ...used, kind: "daily" }], NOW)?.window).toBe("other");
  });
  it("does not take a used-up cap on money for a window of the plan", () => {
    expect(blockOfUsage([{ ...used, kind: "custom" }], NOW)).toBeNull();
  });
  it("finds nothing below 100%, for one model only, or without a reset ahead", () => {
    expect(blockOfUsage([{ ...used, usedPercent: 99 }], NOW)).toBeNull();
    expect(blockOfUsage([{ ...used, model: "small" }], NOW)).toBeNull();
    expect(blockOfUsage([{ ...used, resetsAt: null }], NOW)).toBeNull();
    expect(blockOfUsage([{ ...used, resetsAt: "soon" }], NOW)).toBeNull();
    expect(blockOfUsage([{ ...used, resetsAt: new Date(NOW).toISOString() }], NOW)).toBeNull();
  });
});

describe("text", () => {
  it("names the day only when it is not today", () => {
    expect(when(new Date(2030, 0, 15, 15, 7).getTime(), NOW)).toBe("at 15:07");
    expect(when(new Date(2030, 0, 16, 9, 10).getTime(), NOW)).toBe("tomorrow at 09:10");
    expect(when(new Date(2030, 0, 20, 10, 30).getTime(), NOW)).toBe("on 20 January at 10:30");
  });
  it("says what happens next", () => {
    const limit = { window: "five-hour" as const, resetsAt: NOW + 3 * HOUR };
    expect(textOf({ ...limit, next: "waiting" }, NOW)).toEqual({
      title: "The 5-hour Codex limit is used up",
      body: "It opens at 15:00, and the thread goes on by itself. This is a time limit: you are not charged.",
    });
    expect(textOf({ ...limit, next: "manual" }, NOW).body).toContain("at 15:00. Then continue the thread yourself.");
    expect(textOf({ window: "weekly", resetsAt: NOW, next: "waiting" }, NOW)).toEqual({ title: "The weekly Codex limit was used up", body: "It opened at 12:00." });
  });
});

describe("text in Russian", () => {
  it("names the day only when it is not today", () => {
    expect(when(new Date(2030, 0, 15, 15, 7).getTime(), NOW, "ru")).toBe("в 15:07");
    expect(when(new Date(2030, 0, 16, 9, 10).getTime(), NOW, "ru")).toBe("завтра в 09:10");
    expect(when(new Date(2030, 0, 20, 10, 30).getTime(), NOW, "ru")).toBe("20 января в 10:30");
  });
  it("says what happens next", () => {
    const limit = { window: "five-hour" as const, resetsAt: NOW + 3 * HOUR };
    expect(textOf({ ...limit, next: "waiting" }, NOW, "ru")).toEqual({
      title: "5-часовой лимит Codex исчерпан",
      body: "Откроется в 15:00, тред продолжится сам. Это лимит по времени, деньги не списываются.",
    });
    expect(textOf({ ...limit, next: "manual" }, NOW, "ru").body).toContain("Откроется в 15:00. Потом продолжи тред вручную.");
    expect(textOf({ ...limit, next: "none" }, NOW, "ru").body).toContain("Откроется в 15:00. Это");
    expect(textOf({ window: "weekly", resetsAt: NOW, next: "waiting" }, NOW, "ru")).toEqual({
      title: "Недельный лимит Codex был исчерпан",
      body: "Открылся в 12:00.",
    });
  });
});
