// New Subthread frontend: a thread row action and the dialog it opens.
import { useSyncExternalStore } from "react";
import {
  definePluginApp,
  experimental_NewThreadComposer as NewThreadComposer,
  experimental_THREAD_ACTION_GROUPS as GROUPS,
  experimental_useThread as useThread,
  useBbNavigate,
  useSdk,
  type NewThreadRequest,
  type PluginThreadActionTarget,
} from "@get-bb/plugin-sdk/app";
import { toast } from "sonner";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";

// The action runs outside React, so the dialog's parent thread lives at module scope.
let parent: PluginThreadActionTarget | null = null;
const listeners = new Set<() => void>();

function setParent(next: PluginThreadActionTarget | null) {
  parent = next;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

/** The same test bb's own "New thread in environment" applies. */
function reusable(environment: PluginThreadActionTarget["environment"]) {
  return (
    environment !== null &&
    environment.path !== null &&
    environment.hostLifecycle === "active" &&
    (environment.status === "ready" || environment.status === "provisioning")
  );
}

function SubthreadForm({ target }: { target: PluginThreadActionTarget }) {
  const sdk = useSdk();
  const navigate = useBbNavigate();
  const { thread } = useThread(target.id);

  const create = async (request: NewThreadRequest) => {
    const child = await sdk.threads.spawn({ ...request, parentThreadId: target.id });
    setParent(null);
    toast.success("Subthread created", {
      action: { label: "Open", onClick: () => navigate.toThread(child.id) },
    });
  };

  return (
    <>
      <DialogHeader>
        <div className="flex items-center justify-between gap-2">
          <DialogTitle>New subthread</DialogTitle>
          <DialogClose type="button" className="min-h-11 px-2 text-sm text-muted-foreground md:hidden">Close</DialogClose>
        </div>
        <DialogDescription className="max-md:line-clamp-2 max-md:[overflow-wrap:anywhere] md:truncate md:pr-6">
          {thread?.title ? `In “${thread.title}”` : "In the selected thread"}
        </DialogDescription>
      </DialogHeader>
      <NewThreadComposer
        defaultProjectId={target.projectId}
        {...(target.environment !== null && reusable(target.environment)
          ? { defaultEnvironment: { type: "reuse" as const, environmentId: target.environment.id } }
          : {})}
        draftKey={`subthread:${target.id}`}
        focusRequest={1}
        layout="document"
        placeholder="What should the subthread do?"
        onSubmit={create}
      />
    </>
  );
}

function SubthreadDialog() {
  const target = useSyncExternalStore(subscribe, () => parent);
  return (
    <Dialog open={target !== null} onOpenChange={(open) => !open && setParent(null)}>
      <DialogContent
        className="max-h-[85dvh] max-w-3xl overflow-y-auto max-md:min-w-0 max-md:gap-2 max-md:px-3"
        onOpenAutoFocus={(event) => event.preventDefault()}
      >
        {target === null ? null : <SubthreadForm key={target.id} target={target} />}
      </DialogContent>
    </Dialog>
  );
}

export default definePluginApp((app) => {
  app.slots.experimental_threadAction({
    id: "create",
    title: "New subthread",
    icon: "Plus",
    group: GROUPS.open,
    order: 35,
    item: ({ thread }) =>
      thread.archivedAt !== null || thread.isHidden
        ? null
        : { label: "New subthread", icon: "Plus", run: () => setParent(thread) },
  });
  app.slots.experimental_appOverlay({ id: "dialog", component: SubthreadDialog });
});
