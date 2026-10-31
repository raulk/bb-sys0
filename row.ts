// What a thread row's status glyph shows. Pure so it runs under `node --test`;
// app.tsx draws each glyph.
import { RUNNING_STATUSES } from "./tree.ts";

/** The thread fields the glyph reads; PluginSidebarThread satisfies it. */
export interface RowThread {
  status: string;
  runtimeStatus: string;
  hasPendingInteraction: boolean;
  indicator: string;
  isUnread: boolean;
}

export type StatusGlyph =
  | "waiting"
  | "running"
  | "error"
  | "draft"
  | "unread"
  | "idle";

/**
 * The row's one glyph, most urgent first: waiting on the user, running,
 * failed, an unsent draft (the pencil), unread, idle. A draft yields to
 * running work and to anything that needs the user, so the pencil only shows
 * on a thread that is otherwise at rest.
 */
export function statusGlyph(thread: RowThread, hasDraft: boolean): StatusGlyph {
  if (
    thread.hasPendingInteraction ||
    thread.indicator === "waiting-for-input"
  ) {
    return "waiting";
  }
  if (RUNNING_STATUSES.has(thread.runtimeStatus)) return "running";
  if (
    thread.status === "error" ||
    thread.indicator === "unread-error" ||
    thread.indicator === "queued-failed"
  ) {
    return "error";
  }
  if (hasDraft) return "draft";
  return thread.isUnread ? "unread" : "idle";
}

/** Each glyph's meaning in words, for the row's tooltip. */
export const STATUS_LABELS: Record<StatusGlyph, string> = {
  waiting: "Waiting on you",
  running: "Running",
  error: "Failed",
  draft: "Unsent draft",
  unread: "Unread",
  idle: "Idle",
};
