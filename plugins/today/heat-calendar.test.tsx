// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { HeatCalendar } from "./heat-calendar";
import type { HeatView } from "./server";

vi.mock("@get-bb/plugin-sdk/app", () => ({ experimental_useCodeTheme: () => ({ mode: "light" }) }));
afterEach(cleanup);

const data: HeatView = {
  provider: "claude-code",
  today: "2026-12-16",
  days: [
    { day: "2026-12-15", tokens: 700e6, sessions: 4, detail: { read: 690e6, written: 10e6, messages: 2 } },
    { day: "2026-12-16", tokens: 60e6, sessions: 1, detail: null },
  ],
};
const cell = (container: HTMLElement, day: string) => container.querySelector<HTMLElement>(`[data-day="${day}"]`)!;

it("shades each day by the chosen measure, names it and opens only days with sessions", () => {
  const open = vi.fn();
  const { container, rerender } = render(<HeatCalendar data={data} measure="tokens" onOpen={open} />);
  const steps = () => ["2026-12-14", "2026-12-15", "2026-12-16"].map((day) => cell(container, day).dataset.step);
  expect(steps()).toEqual(["0", "4", "2"]);
  rerender(<HeatCalendar data={data} measure="messages" onOpen={open} />);
  expect(steps()).toEqual(["0", "1", "0"]);

  // The tooltip speaks of the chosen measure only; tokens add their read and write parts.
  const tip = (measure: "tokens" | "messages" | "sessions") => {
    rerender(<HeatCalendar data={data} measure={measure} onOpen={open} />);
    fireEvent.pointerEnter(cell(container, "2026-12-15"));
    return screen.getByRole("status").textContent;
  };
  expect(tip("messages")).toBe("вт, 15 декабря2 сообщенияНажмите: сессии этого дня");
  expect(tip("sessions")).toBe("вт, 15 декабря4 сессииНажмите: сессии этого дня");
  expect(tip("tokens")).toBe("вт, 15 декабря700M токеновчтение кэша690Mзапись10MНажмите: сессии этого дня");
  fireEvent.click(cell(container, "2026-12-14"));
  expect(open).not.toHaveBeenCalled();
  fireEvent.click(cell(container, "2026-12-15"));
  expect(open).toHaveBeenCalledWith("2026-12-15");
});

it("is one tab stop, walked with the arrows and kept within its range", () => {
  const { container } = render(<HeatCalendar data={data} measure="tokens" onOpen={() => {}} />);
  expect(container.querySelectorAll('[data-day][tabindex="0"]')).toHaveLength(1);
  const today = cell(container, "2026-12-16");
  today.focus();
  fireEvent.keyDown(today, { key: "ArrowDown" });
  expect(document.activeElement).toBe(today);
  fireEvent.keyDown(today, { key: "ArrowLeft" });
  expect(document.activeElement).toBe(cell(container, "2026-12-09"));
  expect(screen.getByRole("status").textContent).toContain("Токенов нет");
});
