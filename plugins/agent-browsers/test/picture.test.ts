import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPicture } from "../picture";
import type { ScreenMessage } from "../protocol";

beforeEach(() => void vi.useFakeTimers({ now: 10_000 }));
afterEach(() => void vi.useRealTimers());

function make() {
  const sent: string[] = [];
  const answered: unknown[] = [];
  const page = { looks: "A", slow: 0, fails: 0 };
  let size = { width: 700, height: 800 };
  const picture = createPicture(
    async (method, params) => {
      if (method === "Page.screencastFrameAck") answered.push(params?.sessionId);
      if (method !== "Page.captureScreenshot") return {};
      if (page.fails-- > 0) throw new Error("took too long");
      const data = page.looks;
      if (page.slow > 0) await new Promise((resolve) => setTimeout(resolve, page.slow));
      return { data };
    },
    (message: ScreenMessage) => void (message.t === "frame" && sent.push(`${message.type} ${message.data}${message.width === 700 ? "" : ` ${message.width}`}`)),
    () => size,
  );
  let id = 0;
  const frame = (data: string) => picture.frame({ data, metadata: { deviceWidth: 700, deviceHeight: 800 }, sessionId: ++id });
  return { picture, page, sent, answered, frame, resize: (width: number) => (size = { width, height: 800 }) };
}

describe("the picture", () => {
  it("sends frames while the page moves and an exact picture once it rests", async () => {
    const { page, sent, frame } = make();
    page.slow = 50;
    for (const data of ["1", "2", "3"]) {
      frame(data);
      await vi.advanceTimersByTimeAsync(16);
    }
    expect(sent).toEqual(["jpeg 2", "jpeg 3"]);
    await vi.advanceTimersByTimeAsync(400);
    expect(sent).toEqual(["jpeg 2", "jpeg 3", "png A"]);
  });

  it("answers a single change with the exact picture alone, so that a caret does not make the page flicker", async () => {
    const { page, sent, answered, frame } = make();
    for (const looks of ["caret", "no caret"]) {
      page.looks = looks;
      frame(looks);
      await vi.advanceTimersByTimeAsync(500);
    }
    expect(sent).toEqual(["png caret", "png no caret"]);
    expect(answered).toEqual([1, 2]);
  });

  it("does not answer the frame that its own picture causes, and sends nothing twice", async () => {
    const { picture, sent, answered, frame } = make();
    frame("1");
    await vi.advanceTimersByTimeAsync(10);
    frame("1");
    await vi.advanceTimersByTimeAsync(500);
    await picture.take();
    expect(sent).toEqual(["png A"]);
    expect(answered).toEqual([1, 2]);
  });

  it("drops the picture of a tab that was left meanwhile", async () => {
    const { picture, page, sent } = make();
    page.slow = 50;
    void picture.take();
    picture.reset();
    await vi.advanceTimersByTimeAsync(500);
    expect(sent).toEqual([]);
  });

  it("takes a new picture when the size changed under the last one", async () => {
    const { picture, page, sent, resize } = make();
    page.slow = 50;
    void picture.take();
    resize(390);
    await vi.advanceTimersByTimeAsync(500);
    expect(sent).toEqual(["png A 390"]);
  });

  it("tries again when Chrome gives no picture, and not for ever", async () => {
    const { picture, page, sent, frame } = make();
    page.fails = 2;
    frame("1");
    await vi.advanceTimersByTimeAsync(3_000);
    expect(sent).toEqual(["png A"]);
    page.fails = 1_000;
    await picture.take();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(page.fails).toBeGreaterThan(990);
  });

  it("does not wait for a picture that Chrome holds back", async () => {
    const { picture, page, sent } = make();
    page.slow = 9_000;
    void picture.take();
    page.slow = 0;
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(2_500);
    expect(sent).toEqual(["png A"]);
  });

  it("shows a slow picture when it comes, and never an older one over a newer one", async () => {
    const { picture, page, sent } = make();
    page.slow = 2_000;
    void picture.take();
    await vi.advanceTimersByTimeAsync(2_100);
    expect(sent).toEqual(["png A"]);
    await vi.advanceTimersByTimeAsync(10_000);
    page.looks = "old";
    page.slow = 4_000;
    void picture.take();
    page.looks = "new";
    page.slow = 0;
    await vi.advanceTimersByTimeAsync(10_000);
    expect(sent).toEqual(["png A", "png new"]);
  });

  it("lets Chrome go on after a frame that another one overtook", () => {
    const { picture, answered, frame } = make();
    ["1", "2", "3"].forEach(frame);
    expect(answered).toEqual([1]);
    picture.arrived();
    expect(answered).toEqual([1, 2, 3]);
  });
});
