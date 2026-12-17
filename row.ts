// Which status a thread row shows. Pure so it runs under `node --test`;
// app.tsx draws it: a glyph for running and draft, a row tint for the
// states that need the user.
import {
  RUNNING_STATUSES,
  hasBackgroundWork,
  isWorking,
  subtreeThreads,
  type TreeNode,
  type TreeThread,
} from "./tree.ts";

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

/**
 * The most urgent status among threads hidden in a collapsed node, so
 * collapsing never hides work that needs the user: waiting on the user,
 * failed, running, unread, else idle. Drafts aren't rolled up; they are
 * the user's own pending input, shown on their own row.
 */
export function rollupGlyph(threads: readonly RowThread[]): StatusGlyph {
  const glyphs = new Set(threads.map((thread) => statusGlyph(thread, false)));
  for (const glyph of ["waiting", "error", "running", "unread"] as const) {
    if (glyphs.has(glyph)) return glyph;
  }
  return "idle";
}

/**
 * What a row's trace shows, most urgent first: something in it waits on the
 * user, the thread itself is working, its sub-agents (or its own background
 * agents, workflows or commands) are working while it isn't ("delegating"),
 * something in it failed, something in it is unread, else idle. Work
 * outranks failure, so an old failed worker doesn't paint a busy session red. Covers the node's
 * whole subtree, so a session's rail speaks for everything under it.
 */
export type RailState =
  | "waiting"
  | "error"
  | "running"
  | "delegating"
  | "unread"
  | "idle";

export function railState<T extends TreeThread & RowThread>(
  node: TreeNode<T>,
): RailState {
  const threads = subtreeThreads(node);
  const rollup = rollupGlyph(threads);
  if (rollup === "waiting") return rollup;
  if (RUNNING_STATUSES.has(node.thread.runtimeStatus)) return "running";
  if (hasBackgroundWork(node.thread) || threads.slice(1).some(isWorking)) {
    return "delegating";
  }
  // rollupGlyph ranks running above failed; here work is already handled,
  // so check failures across the subtree directly.
  if (threads.some((thread) => statusGlyph(thread, false) === "error")) {
    return "error";
  }
  return rollup === "unread" ? "unread" : "idle";
}

/** Each rail state in words, for the rail's accessible name. */
export const RAIL_LABELS: Record<RailState, string> = {
  waiting: "Waiting on you",
  error: "Failed",
  running: "Working",
  delegating: "Sub-agents working",
  unread: "Unread",
  idle: "Idle",
};
