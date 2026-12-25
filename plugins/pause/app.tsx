// Pause: one button in the sidebar footer, and a mark on it while something is on pause.
import { useCallback, useEffect } from "react";
import { definePluginApp, useRealtime, useRealtimeConnectionState, useRpc } from "@get-bb/plugin-sdk/app";
import { PauseCard } from "./card";
import { CHANGED, type rpcContract } from "./schema";
import "./app.css";

/** The footer icon belongs to bb and cannot change: the mark is drawn over it by CSS, from this attribute. */
function PauseMark() {
  const rpc = useRpc<typeof rpcContract>();
  const connection = useRealtimeConnectionState();
  const read = useCallback(() => {
    rpc.call("state").then(
      ({ on }) => document.documentElement.toggleAttribute("data-bb-pause-on", on),
      () => undefined,
    );
  }, [rpc]);
  useEffect(() => {
    if (connection !== "reconnecting") read();
  }, [connection, read]);
  useRealtime(CHANGED, read);
  useEffect(() => () => document.documentElement.removeAttribute("data-bb-pause-on"), []);
  return null;
}

export default definePluginApp((app) => {
  app.experimental_sidebarFooter.register({ kind: "disclosure", id: "pause", label: "Пауза", icon: "pause/pause", component: PauseCard });
  app.slots.experimental_appOverlay({ id: "mark", component: PauseMark });
});
