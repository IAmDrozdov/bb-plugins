// Draws an empty Threads group while bb's own list leaves it out; see README.md.
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { experimental_Icon as Icon, useBbNavigate, useRpc } from "@get-bb/plugin-sdk/app";
import { toast } from "sonner";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import type { rpcContract } from "./server";
import { groupAfterThreads, THREADS, type Lifecycle, type ThreadsGroupState } from "./threads-group";

// Long enough for bb to store the preference behind the change on screen.
const READ_DELAY_MS = 300;
const FILTERS: readonly { lifecycle: Lifecycle; label: string }[] = [
  { lifecycle: "active", label: "Active" },
  { lifecycle: "archived", label: "Archived" },
];

// The hover classes (bb-sidebar-hover-actions…) are bb's own.
export const THREADS_CSS = `
[data-start-presets-threads] [data-sidebar="group-label"] { display: flex; align-items: center; height: 24px; padding-left: 8px; border-radius: 6px; background: var(--sidebar); color: var(--muted-foreground); font-size: 12px; line-height: 20px; }
[data-start-presets-threads] [data-sidebar="group-label"] > span:first-child { display: flex; flex: 1; align-items: center; gap: 4px; min-width: 0; }
[data-start-presets-threads] .bb-sidebar-hover-actions { display: inline-flex; gap: 2px; }
[data-start-presets-threads] button { display: inline-flex; flex-shrink: 0; align-items: center; justify-content: center; width: 28px; height: 28px; border-radius: 6px; color: var(--subtle-foreground); cursor: pointer; }
[data-start-presets-threads] button:is(:hover, [data-state="open"]) { color: var(--muted-foreground); background: var(--state-hover); }
[data-start-presets-threads] button:focus-visible { outline: 2px solid var(--ring); outline-offset: -2px; }
[data-start-presets-threads] button svg { width: 16px; height: 16px; }
[data-start-presets-threads] button[aria-label$=" section"] svg { width: 12px; height: 12px; }
[data-start-presets-threads] button[aria-label^="Collapse"] svg { transform: rotate(90deg); }
[data-start-presets-threads-empty] { display: flex; align-items: center; gap: 8px; margin-top: 4px; padding: 2px 8px; color: color-mix(in oklab, var(--subtle-foreground) 60%, transparent); font-size: 12px; line-height: 16px; }
[data-start-presets-threads-empty] svg { flex-shrink: 0; width: 14px; height: 14px; }
`;

interface Props {
  /** The project bb keeps threads without a project in. */
  projectId: string;
  /** bb's own groups on screen, in order. */
  groups: ReadonlyMap<string, HTMLElement>;
}

export function ThreadsGroup({ projectId, groups }: Props) {
  const rpc = useRpc<typeof rpcContract>();
  const navigate = useBbNavigate();
  const [state, setState] = useState<ThreadsGroupState | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [host] = useState(() => {
    const element = document.createElement("div");
    element.dataset.sidebarVisibilityGroup = THREADS;
    element.dataset.startPresetsThreads = "";
    return element;
  });

  const fail = useCallback((cause: unknown) => {
    toast.error(`Группа Threads: ${cause instanceof Error ? cause.message : String(cause)}`, { id: "start-presets-threads" });
  }, []);
  const newest = useRef(0);
  const load = useCallback(() => {
    const mine = ++newest.current;
    rpc.call("threadsGroup").then((next) => {
      if (mine === newest.current) setState(next);
    }, fail);
  }, [rpc, fail]);
  const order = [...groups.keys()];
  useEffect(() => {
    const timer = setTimeout(load, READ_DELAY_MS);
    return () => clearTimeout(timer);
  }, [load, order.join(" ")]);

  const isShown = state !== null && state.shown;
  const list = [...groups.values()][0]?.parentElement ?? null;
  const next = groups.get(groupAfterThreads(state?.sectionOrder ?? [], order) ?? "") ?? null;
  // Every render: bb may have put a group of its own after ours.
  useLayoutEffect(() => {
    if (!isShown || list === null) host.remove();
    else if (host.parentElement !== list || host.nextElementSibling !== next) list.insertBefore(host, next);
  });
  useEffect(() => () => host.remove(), [host]);
  if (!isShown) return null;

  const { folded, lifecycles } = state;
  const fold = () => {
    // A read that began before this click would undo it.
    newest.current += 1;
    setState({ ...state, folded: !folded });
    void rpc.call("foldThreads", { folded: !folded }).catch(fail).then(load);
  };
  const filter = (lifecycle: Lifecycle, on: boolean) => {
    const others = lifecycles.filter((each) => each !== lifecycle);
    void rpc.call("setLifecycles", { lifecycles: on ? [...others, lifecycle] : others }).catch(fail).then(load);
  };
  return createPortal(
    <div data-sidebar-sticky-group="">
      <div data-sidebar="group-label" data-sidebar-sticky-tier="label" className="bb-sidebar-hover-actions-row">
        <span>
          <span title="Threads">Threads</span>
          <button type="button" aria-expanded={!folded} aria-label={folded ? "Expand Threads section" : "Collapse Threads section"} onClick={fold}>
            <Icon name="ChevronRight" aria-hidden />
          </button>
        </span>
        <span data-sidebar-trailing-controls="">
          <span className="bb-sidebar-hover-actions" data-sidebar-hover-actions-mobile="always" data-sidebar-hover-actions-open={menuOpen ? "true" : undefined}>
            <button type="button" aria-label="New thread in Threads" onClick={() => navigate.toCompose({ projectId, focusPrompt: true })}>
              <Icon name="MessageSquarePlus" aria-hidden />
            </button>
            <DropdownMenu open={menuOpen} onOpenChange={setMenuOpen}>
              <DropdownMenuTrigger asChild>
                <button type="button" aria-label="Threads actions">
                  <Icon name="MoreHorizontal" aria-hidden />
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent side="right" align="start" sideOffset={8} mobileTitle="Threads actions">
                <DropdownMenuLabel>Filter</DropdownMenuLabel>
                {FILTERS.map(({ lifecycle, label }) => (
                  <DropdownMenuCheckboxItem
                    key={lifecycle}
                    checked={lifecycles.includes(lifecycle)}
                    // bb keeps at least one of them on.
                    disabled={lifecycles.length === 1 && lifecycles[0] === lifecycle}
                    onCheckedChange={(on) => filter(lifecycle, on === true)}
                  >
                    {label}
                  </DropdownMenuCheckboxItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          </span>
        </span>
      </div>
      {folded ? null : (
        <div data-start-presets-threads-empty="">
          <Icon name="MessageSquare" aria-hidden />
          No threads
        </div>
      )}
    </div>,
    host,
  );
}
