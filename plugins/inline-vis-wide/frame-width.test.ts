import { expect, test } from "vitest";
import { draggedWidth, snapped, WHOLE } from "./frame-width.js";

test("the edge stays under the pointer while the other one mirrors it", () => {
  expect(draggedWidth(1000, 50, "right", false)).toBe(1100);
  expect(draggedWidth(1000, -50, "left", false)).toBe(1100);
  expect(draggedWidth(1000, -50, "right", false)).toBe(900);
  expect(draggedWidth(1000, 50, "left", false)).toBe(900);
});

test("a document pinned to the left moves one edge", () => {
  expect(draggedWidth(1000, 50, "right", true)).toBe(1050);
});

test("near the edges of the chat a drag takes the whole chat", () => {
  expect(snapped(1375, 1100, 1408)).toBe(1375);
  expect(snapped(1376, 1100, 1408)).toBe(WHOLE);
  expect(snapped(3000, 1408, 1408)).toBe(WHOLE);
});

test("a small drag inward near the edges does not jump outward", () => {
  expect(snapped(1390, 1400, 1420)).toBe(1390);
  expect(snapped(1400, 1408, 1408)).toBe(1400);
});

test("a drag far past the other edge gives no negative width", () => {
  expect(draggedWidth(700, -900, "right", false)).toBe(0);
});
