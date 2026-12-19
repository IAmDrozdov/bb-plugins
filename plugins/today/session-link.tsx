// Where a session opens: its bb thread, else the Claude Code or Codex app by deep link.
import { useBbNavigate } from "@get-bb/plugin-sdk/app";
import { useCallback } from "react";

/** For a grouped bb session, threadId is the owning thread, including for its workers. */
export interface SessionRef {
  threadId?: string | null;
  providerId?: string | null;
  sessionId?: string | null;
}

export type SessionTarget = { app: "bb"; threadId: string } | { app: "Claude Code" | "Codex"; url: string };

const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

/** Construct only known routes from IDs. Names and log-supplied URLs are never links. */
export function sessionTarget({ threadId, providerId, sessionId }: SessionRef): SessionTarget | null {
  if (threadId) {
    return /^thr_[A-Za-z0-9_-]+$/.test(threadId) ? { app: "bb", threadId } : null;
  }
  if (!sessionId) return null;
  if (providerId === "codex" && uuid.test(sessionId)) {
    return { app: "Codex", url: `codex://threads/${sessionId}` };
  }
  if (providerId === "claude-code") {
    if (uuid.test(sessionId)) {
      return { app: "Claude Code", url: `claude://resume?session=${sessionId}` };
    }
    if (/^local_[A-Za-z0-9-]{1,64}$/.test(sessionId)) {
      return { app: "Claude Code", url: `claude://code/continue?session=${sessionId}` };
    }
    if (/^(session|cse)_[A-Za-z0-9_-]+$/.test(sessionId)) {
      return { app: "Claude Code", url: `claude://code/${sessionId}` };
    }
  }
  return null;
}

/** Opens a session; returns the link bb could not hand to the app, or null when it went through. */
export function useOpenSession(): (session: SessionRef) => string | null {
  const navigate = useBbNavigate();
  return useCallback(
    (session: SessionRef) => {
      const target = sessionTarget(session);
      if (target === null) return null;
      if (target.app === "bb") {
        navigate.toThread(target.threadId);
        return null;
      }
      return navigate.openUrl(target.url) ? null : target.url;
    },
    [navigate],
  );
}
