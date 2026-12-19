// The divider in the project list: projects under it stay folded until it is opened.
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useRealtime, useRpc } from "@get-bb/plugin-sdk/app";
import { toast } from "sonner";
import { sumActivity, type Activity } from "./activity";
import { Dots } from "./dots";
import type { rpcContract } from "./server";
import { isArranged, SHELF } from "./shelf-order";
import { Inside } from "./sidebar-dom";

const PREFIX = "project:";
// Long enough for bb's own reorder after a drop to arrive first.
const ARRANGE_DELAY_MS = 1200;

interface Props {
  groups: ReadonlyMap<string, HTMLElement>;
  activity: ReadonlyMap<string, Activity>;
}

export function Shelf({ groups, activity }: Props) {
  const rpc = useRpc<typeof rpcContract>();
  const [shelved, setShelved] = useState<ReadonlySet<string> | null>(null);
  const [open, setOpen] = useState(false);
  const line = useRef<HTMLDivElement>(null);

  const fail = useCallback((error: unknown) => {
    toast.error(`Линия в списке проектов: ${error instanceof Error ? error.message : String(error)}`);
  }, []);
  useEffect(() => {
    rpc.call("shelf").then((ids) => setShelved(new Set(ids)), fail);
  }, [rpc, fail]);
  useRealtime(SHELF, (payload) => {
    if (Array.isArray(payload)) setShelved(new Set(payload.filter((id) => typeof id === "string")));
  });

  // bb reorders the project itself; the side of the line it was dropped on decides whether it is shelved.
  useEffect(() => {
    let dragged: string | null = null;
    const down = (event: PointerEvent) => {
      const label = event.target instanceof Element ? event.target.closest('[data-sidebar="group-label"]') : null;
      dragged = label?.closest<HTMLElement>("[data-sidebar-project-id]")?.dataset.sidebarProjectId ?? null;
    };
    const up = (event: PointerEvent) => {
      const projectId = dragged;
      dragged = null;
      const top = line.current?.getBoundingClientRect().top;
      if (projectId === null || top === undefined || shelved === null) return;
      if (document.body.dataset.sidebarDragging !== "true") return;
      const below = event.clientY >= top;
      if (below === shelved.has(projectId)) return;
      const next = new Set(shelved);
      if (below) next.add(projectId);
      else next.delete(projectId);
      setShelved(next);
      rpc.call("setShelved", { projectId, shelved: below }).catch((error: unknown) => {
        setShelved(shelved);
        fail(error);
      });
    };
    document.addEventListener("pointerdown", down, true);
    document.addEventListener("pointerup", up, true);
    return () => {
      document.removeEventListener("pointerdown", down, true);
      document.removeEventListener("pointerup", up, true);
    };
  }, [rpc, shelved, fail]);

  const projects = [...groups].filter(([key]) => key.startsWith(PREFIX));
  const order = projects.map(([key]) => key.slice(PREFIX.length)).join(" ");
  const arranged = shelved === null || isArranged(order.split(" "), shelved);
  useEffect(() => {
    if (arranged) return;
    const timer = setTimeout(() => void rpc.call("arrangeShelf", { projectIds: order.split(" ") }).catch(fail), ARRANGE_DELAY_MS);
    return () => clearTimeout(timer);
  }, [rpc, arranged, order, fail]);

  const folded = projects.filter(([key]) => shelved?.has(key.slice(PREFIX.length)));
  useLayoutEffect(() => {
    for (const [, element] of folded) element.dataset.startPresetsShelved = open ? "open" : "closed";
    return () => {
      for (const [, element] of folded) delete element.dataset.startPresetsShelved;
    };
  });

  const last = projects.at(-1);
  if (shelved === null || last === undefined) return null;
  const first = folded[0];
  const name = open ? "Свернуть скрытые проекты" : "Показать скрытые проекты";
  return (
    <>
      <Inside parent={(first ?? last)[1]} at={first === undefined ? "end" : "start"}>
        <div ref={line} data-start-presets-line="">
          {first === undefined ? null : (
            <button type="button" aria-expanded={open} aria-label={name} onClick={() => setOpen((value) => !value)}>
              <svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d={open ? "m6 9 6 6 6-6" : "m9 6 6 6-6 6"} />
              </svg>
              {folded.length}
              {open ? null : <Dots activity={sumActivity(folded.map(([key]) => activity.get(key)))} />}
            </button>
          )}
          <hr />
        </div>
      </Inside>
      {first !== undefined && open ? (
        <Inside parent={last[1]} at="end">
          <div data-start-presets-line="">
            <hr />
          </div>
        </Inside>
      ) : null}
    </>
  );
}
