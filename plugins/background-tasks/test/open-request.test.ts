import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { openWhenReady, PANEL_READY_MS } from "../open-request";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

test("a panel that is ready opens the tab once", () => {
  const tryOpen = vi.fn(() => true);
  const declined = vi.fn();
  openWhenReady(tryOpen, declined);
  vi.advanceTimersByTime(PANEL_READY_MS * 2);
  expect(tryOpen).toHaveBeenCalledTimes(1);
  expect(declined).not.toHaveBeenCalled();
});

test("a panel that has just mounted gets the tab a moment later, without an error", () => {
  const tryOpen = vi.fn(() => true).mockReturnValueOnce(false).mockReturnValueOnce(false);
  const declined = vi.fn();
  openWhenReady(tryOpen, declined);
  vi.advanceTimersByTime(PANEL_READY_MS * 2);
  expect(tryOpen).toHaveBeenCalledTimes(3);
  expect(declined).not.toHaveBeenCalled();
});

test("a panel that keeps declining gives one error", () => {
  const declined = vi.fn();
  openWhenReady(() => false, declined);
  vi.advanceTimersByTime(PANEL_READY_MS * 3);
  expect(declined).toHaveBeenCalledTimes(1);
});

test("a thread that closes stops the tries", () => {
  const tryOpen = vi.fn(() => false);
  const declined = vi.fn();
  openWhenReady(tryOpen, declined)();
  vi.advanceTimersByTime(PANEL_READY_MS * 3);
  expect(tryOpen).toHaveBeenCalledTimes(1);
  expect(declined).not.toHaveBeenCalled();
});
