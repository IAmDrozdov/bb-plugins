// Force Click: a harder press on a thread row opens its menu.
import { useEffect, useRef } from "react";
import { definePluginApp, useRealtime } from "@get-bb/plugin-sdk/app";
import { FORCE } from "./channel";
import { watchPresses } from "./press";

function ForceClick() {
  const presses = useRef<ReturnType<typeof watchPresses> | null>(null);
  useEffect(() => {
    const watch = watchPresses();
    presses.current = watch;
    return () => {
      presses.current = null;
      watch.stop();
    };
  }, []);
  useRealtime(FORCE, () => presses.current?.force());
  return null;
}

export default definePluginApp((app) => {
  app.slots.experimental_appOverlay({ id: "presses", component: ForceClick });
});
