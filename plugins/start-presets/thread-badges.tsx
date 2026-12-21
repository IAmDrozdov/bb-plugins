// Git state and project name at the right end of a thread row.
import { useEffect, useState } from "react";
import { useRpc, type PluginSidebarThread } from "@get-bb/plugin-sdk/app";
import type { ChatGit } from "./chat-git";
import type { PrState } from "./git";
import type { rpcContract } from "./server";
import { Inside } from "./sidebar-dom";

const REFRESH_MS = 30_000;
const STALL_MS = 20_000;
const MAX_PRS = 3;
export const PR: Record<PrState, { label: string; color: string }> = {
  open: { label: "PR открыт", color: "#22a352" },
  draft: { label: "PR черновик", color: "#8b8b8b" },
  merged: { label: "PR влит", color: "#8957e5" },
  closed: { label: "PR закрыт", color: "#ef4444" },
  unknown: { label: "PR, состояние неизвестно", color: "#8b8b8b" },
};
export const WORKTREE = {
  clean: { label: "ворктри без локальных изменений", color: "#8b8b8b" },
  changed: { label: "ворктри с локальными изменениями", color: "var(--muted-foreground)" },
  unpushed: { label: "есть неотправленные коммиты", color: "var(--muted-foreground)" },
};

/** Git facts by thread id; read again when a thread changes state and every half a minute. */
export function useChatGit(threads: readonly PluginSidebarThread[]): Record<string, ChatGit> {
  const rpc = useRpc<typeof rpcContract>();
  const [facts, setFacts] = useState<Record<string, ChatGit>>({});
  const visible = threads.filter((thread) => !thread.isHidden).slice(0, 200);
  const signature = visible.map((thread) => `${thread.id} ${thread.status}`).sort().join("\n");
  useEffect(() => {
    let live = true;
    const threadIds = signature === "" ? [] : signature.split("\n").map((line) => line.split(" ")[0] ?? "");
    let generation = 0;
    let startedAt = 0;
    const load = async () => {
      // A stalled read must not stop polling: after STALL_MS the next tick starts over.
      if (Date.now() - startedAt < STALL_MS || document.hidden || !threadIds.length) return;
      const turn = ++generation;
      startedAt = Date.now();
      try {
        const ready = await rpc.call("chatGit", { threadIds, early: true });
        if (!live || turn !== generation) return;
        const missing = threadIds.filter((id) => !Object.hasOwn(ready, id));
        if (missing.length && missing.length < threadIds.length) {
          setFacts((prev) => ({ ...prev, ...ready }));
        }
        const rest = missing.length ? await rpc.call("chatGit", { threadIds: missing }) : {};
        if (live && turn === generation) setFacts({ ...ready, ...rest });
      } catch {
        // Keep the last known facts on a failed read.
      } finally {
        if (turn === generation) startedAt = 0;
      }
    };
    load();
    const timer = setInterval(load, REFRESH_MS);
    document.addEventListener("visibilitychange", load);
    return () => {
      live = false;
      clearInterval(timer);
      document.removeEventListener("visibilitychange", load);
    };
  }, [rpc, signature]);
  return facts;
}

export const BRANCH = "M6 3v12M18 9a3 3 0 1 0 0-6 3 3 0 0 0 0 6ZM6 21a3 3 0 1 0 0-6 3 3 0 0 0 0 6ZM18 9a9 9 0 0 1-9 9";
export const WORKTREE_ICON = {
  clean: BRANCH,
  changed: "M3 21l5-1L21 7l-4-4L4 16zM14 6l4 4",
  unpushed: "M12 20V4m-7 7 7-7 7 7",
};
export const PULL = "M18 21a3 3 0 1 0 0-6 3 3 0 0 0 0 6ZM6 9a3 3 0 1 0 0-6 3 3 0 0 0 0 6ZM13 6h3a2 2 0 0 1 2 2v7M6 9v12";

export function Glyph({ path, label, color }: { path: string; label: string; color: string }) {
  return (
    <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke={color} strokeWidth="2.25" strokeLinecap="round" strokeLinejoin="round" role="img" aria-label={label}>
      <path d={path} />
    </svg>
  );
}

interface Props {
  row: HTMLElement;
  project: string | undefined;
  git: ChatGit | undefined;
}

export function ThreadBadges({ row, project, git }: Props) {
  const worktree = git?.worktree ?? null;
  const prs = git?.prs ?? [];
  if (project === undefined && worktree === null && prs.length === 0) return null;
  return (
    <Inside parent={row} at="end">
      <span data-start-presets-badges="">
        {worktree === null ? null : <Glyph path={WORKTREE_ICON[worktree]} {...WORKTREE[worktree]} />}
        {prs.slice(0, MAX_PRS).map((state, index) => (
          <Glyph key={index} path={PULL} {...PR[state]} />
        ))}
        {project === undefined ? null : <span data-start-presets-project="">{project}</span>}
      </span>
    </Inside>
  );
}
