// @vitest-environment jsdom
import { renderSlot } from "@get-bb/plugin-sdk/testing/app";
import { cleanup, fireEvent } from "@testing-library/react";
import { useState } from "react";
import { afterEach, expect, it } from "vitest";
import { sessionTarget, useOpenSession, type SessionRef } from "./session-link";

const uuid = "00000000-0000-4000-8000-0123456789ab";

function Opener({ session }: { session: SessionRef }) {
  const open = useOpenSession();
  const [failed, setFailed] = useState<string | null>(null);
  return (
    <>
      <button type="button" onClick={() => setFailed(open(session))}>
        Открыть
      </button>
      {failed === null ? null : <span role="alert">{failed}</span>}
    </>
  );
}
const render = (session: SessionRef, handled = true) =>
  renderSlot({ component: Opener }, { session }, { openUrl: () => handled });

afterEach(cleanup);

it.each(["claude-code", "codex"])("opens the owning bb thread for %s", (providerId) => {
  const view = render({ threadId: "thr_parent", providerId, sessionId: uuid });
  fireEvent.click(view.getByRole("button"));
  expect(view.inspection.navigateCalls).toEqual([{ method: "toThread", threadId: "thr_parent" }]);
});

it.each([
  ["claude-code", uuid, `claude://resume?session=${uuid}`],
  ["claude-code", "local_abc", "claude://code/continue?session=local_abc"],
  ["claude-code", "session_abc", "claude://code/session_abc"],
  ["claude-code", "cse_abc", "claude://code/cse_abc"],
  ["codex", uuid, `codex://threads/${uuid}`],
])("opens %s session %s", (providerId, sessionId, url) => {
  const view = render({ providerId, sessionId });
  fireEvent.click(view.getByRole("button"));
  expect(view.inspection.navigateCalls).toEqual([{ method: "openUrl", url }]);
  expect(view.queryByRole("alert")).toBeNull();
});

it("returns the link when the client declines the protocol", () => {
  const view = render({ providerId: "codex", sessionId: uuid }, false);
  fireEvent.click(view.getByRole("button"));
  expect(view.getByRole("alert").textContent).toBe(`codex://threads/${uuid}`);
});

it.each([
  {},
  { providerId: "unknown", sessionId: uuid },
  { providerId: "claude-code", sessionId: "session_example?param=1" },
  { providerId: "codex", sessionId: "new" },
  { threadId: "invalid", providerId: "codex", sessionId: uuid },
])("resolves no destination for %o", (session) => {
  expect(sessionTarget(session)).toBeNull();
  const view = render(session);
  fireEvent.click(view.getByRole("button"));
  expect(view.inspection.navigateCalls).toHaveLength(0);
});
