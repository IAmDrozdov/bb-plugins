// The picture of a page for its viewer: quick frames while the page moves, an exact one as soon as it rests.
import type { ScreenMessage } from "./protocol";

/** Without a new frame for this long the page rests. */
const REST_MS = 120;
/** A frame this long after the one before is no motion: a caret, a hover, a page that opened a menu. */
const ALONE_MS = 250;

/** Chrome may hold a picture for seconds while the page goes to another address. */
const PATIENCE_MS = 1_500;
const RETRY_MS = 700;
const RETRIES = 3;

export interface Frame {
  data: string;
  metadata: { deviceWidth: number; deviceHeight: number };
  sessionId: number;
}

function inTime<T>(work: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  const late = new Promise<never>((_resolve, reject) => (timer = setTimeout(() => reject(new Error("No picture in time")), PATIENCE_MS)));
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
}

export function createPicture(page: (method: string, params?: Record<string, unknown>) => Promise<Record<string, unknown>>, send: (message: ScreenMessage) => void, sizeOf: () => { width: number; height: number } | null) {
  /** Frames on their way to the viewer. Chrome waits for the answer before it draws more. */
  let owed: number[] = [];
  let lastFrame = "";
  let lastAt = 0;
  /** The exact picture on the viewer's screen, empty when something newer covers it. */
  let shown = "";
  /** Changes with every frame sent and every new tab: a picture asked for before that is old. */
  let version = 0;
  let taking = false;
  /** Pictures asked for, and the last of them that came: an older one may come late. */
  let asked = 0;
  let came = 0;
  let failed = 0;
  let rest: ReturnType<typeof setTimeout> | undefined;

  const answer = (sessionId: number) => void page("Page.screencastFrameAck", { sessionId }).catch(() => undefined);
  function restIn(ms: number): void {
    clearTimeout(rest);
    rest = setTimeout(() => void take(), ms);
  }

  /** Asks for the picture in the density of the viewer's screen and without loss: Chrome's own frames have neither. */
  async function take(): Promise<void> {
    if (taking) return restIn(REST_MS);
    // The size that the viewer gave to the page. The page itself is not asked: it could lie, and move the taps with that.
    const size = sizeOf();
    if (size === null) return;
    taking = true;
    const [mine, then] = [++asked, version];
    const come = ({ data }: Record<string, unknown>) => {
      failed = 0;
      if (then !== version || mine < came || typeof data !== "string" || data === shown) return;
      if (sizeOf() !== size) return restIn(REST_MS);
      came = mine;
      shown = data;
      send({ t: "frame", type: "png", data, width: size.width, height: size.height });
    };
    try {
      // One that is late still counts, but the next one does not wait for it.
      await inTime(page("Page.captureScreenshot", { format: "png", optimizeForSpeed: true }).then(come));
    } catch {
      // A dialog may hold the page, or its tab may be gone.
      if (then === version && failed++ < RETRIES) restIn(RETRY_MS);
    } finally {
      taking = false;
    }
  }

  return {
    take,
    frame({ data, metadata, sessionId }: Frame): void {
      // The exact picture makes Chrome send the frame it has sent already.
      if (data === lastFrame) return answer(sessionId);
      const alone = Date.now() - lastAt > ALONE_MS;
      lastFrame = data;
      lastAt = Date.now();
      failed = 0;
      restIn(alone ? 0 : REST_MS);
      if (alone) return answer(sessionId);
      version++;
      shown = "";
      owed.push(sessionId);
      send({ t: "frame", type: "jpeg", data, width: metadata.deviceWidth, height: metadata.deviceHeight });
    },
    /** The viewer has the last picture. One that was overtaken on the way never says so. */
    arrived(): void {
      owed.splice(0).forEach(answer);
    },
    /** Another tab, or none: nothing of the last one counts. */
    reset(): void {
      clearTimeout(rest);
      failed = 0;
      version++;
      owed = [];
      lastFrame = shown = "";
      lastAt = 0;
    },
  };
}
