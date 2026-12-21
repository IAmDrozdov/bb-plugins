import { useEffect, useState, useSyncExternalStore } from "react";
import {
  definePluginApp,
  experimental_THREAD_ACTION_GROUPS as groups,
  useBbNavigate,
  useRpc,
} from "@get-bb/plugin-sdk/app";
import { Dialog, DialogClose, DialogContent, DialogTitle, DialogDescription } from "./components/ui/dialog";
import { Button } from "./components/ui/button";
import type { rpcContract } from "./server";
import type { Report } from "./schema";
import { Dashboard, Scope } from "./dashboard";
import { WorkflowLinks } from "./workflow-card";
import "./app.css";

const subscribers = new Set<() => void>();
let target: string | null = null;
function show(id: string | null) {
  target = id;
  for (const update of subscribers) update();
}
function subscribe(update: () => void) {
  subscribers.add(update);
  return () => {
    subscribers.delete(update);
  };
}

function Usage({ threadId, modal = false }: { threadId: string; modal?: boolean }) {
  const rpc = useRpc<typeof rpcContract>();
  const nav = useBbNavigate();
  const [selected, set] = useState("");
  const [data, setData] = useState<Report>();
  const [revision, refresh] = useState(0);
  const [error, setError] = useState(false);
  const [busy, setBusy] = useState(true);
  useEffect(() => {
    let current = true;
    setBusy(true);
    setError(false);
    rpc.call("usage", { threadId }).then(
      (result) => {
        if (current) {
          setData(result);
          setBusy(false);
        }
      },
      () => {
        if (current) {
          setError(true);
          setBusy(false);
        }
      },
    );
    return () => {
      current = false;
    };
  }, [rpc, threadId, revision]);
  const open = (id: string) => {
    if (modal) show(null);
    nav.toThread(id);
  };
  return (
    <section className="tu">
      <div className="tu-head">
        <div className="tu-stack">
          <strong className="tu-title">{data?.threads[0]?.title || "Thread usage"}</strong>
          <span className="tu-muted">
            {data
              ? (data.threads.length === 1 ? "1 thread" : data.threads.length + " threads") +
                " · Updated " +
                new Date(data.at).toLocaleTimeString()
              : "Reading thread history…"}
          </span>
        </div>
        {data && <Scope data={data} selected={selected} set={set} />}
        <Button variant="outline" size="sm" disabled={busy} onClick={() => refresh((n) => n + 1)}>
          {busy ? "Loading…" : error ? "Retry" : "Refresh"}
        </Button>
      </div>
      {error && <p role="alert">Couldn’t load the full report. Check the thread and retry.</p>}
      {data && <Dashboard data={data} open={open} selected={selected} set={set} />}
    </section>
  );
}
function Overlay() {
  const threadId = useSyncExternalStore(subscribe, () => target);
  return (
    <Dialog
      open={threadId !== null}
      onOpenChange={(open) => {
        if (!open) show(null);
      }}
    >
      <DialogContent
        className="max-h-[90dvh] w-full md:w-[96vw] max-w-5xl gap-2 overflow-y-auto px-3 pt-1 pb-4 md:p-5"
        onOpenAutoFocus={(e) => e.preventDefault()}
      >
        <div className="flex items-center justify-between gap-2">
          <DialogTitle>Thread usage</DialogTitle>
          <DialogClose type="button" className="min-h-11 px-2 text-sm text-muted-foreground md:hidden">
            Close
          </DialogClose>
        </div>
        <DialogDescription className="sr-only">
          Timing, model calls and tokens for this thread and its children
        </DialogDescription>
        {threadId && <Usage key={threadId} threadId={threadId} modal />}
      </DialogContent>
    </Dialog>
  );
}

export default definePluginApp((app) => {
  app.slots.experimental_threadAction({
    id: "usage",
    title: "Thread usage",
    icon: "Activity",
    group: groups.open,
    order: 40,
    item: ({ thread }) => ({ label: "Thread usage", icon: "Activity", run: () => show(thread.id) }),
  });
  app.slots.experimental_threadHeaderRow({ id: "workflow-details", component: WorkflowLinks });
  app.slots.experimental_appOverlay({ id: "report", component: Overlay });
  app.slots.experimental_tab({
    context: { kind: "thread" },
    availability: "action",
    id: "usage",
    title: "Thread usage",
    icon: "Activity",
    layout: "flush",
    component: ({ threadId }) => (
      <div className="tu-panel">
        <Usage key={threadId} threadId={threadId} />
      </div>
    ),
  });
});
