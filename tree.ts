// The tree the panel draws, built from the sidebar's live thread view.
// Pure so it runs under `node --test` without the bb runtime; app.tsx passes
// the host's PluginSidebarThread / PluginSidebarProject records straight in.

/** The thread fields the tree reads; PluginSidebarThread satisfies it. */
export interface TreeThread {
  id: string;
  projectId: string;
  parentThreadId: string | null;
  status: string;
  /** `status` refined by host and environment readiness ("provisioning", "waiting-for-host"). */
  runtimeStatus: string;
  /** The agent is blocked on an approval or a question. */
  hasPendingInteraction: boolean;
  /** bb's row indicator, e.g. "waiting-for-input", "unread-error", "queued-failed". */
  indicator: string;
  /** Live background work; all zero means nothing runs. */
  activity: {
    workflows: number;
    backgroundAgents: number;
    backgroundCommands: number;
  };
  /** Epoch ms of the thread's latest attention-worthy event; bb's own list sorts idle threads on it. */
  latestAttentionAt: number;
  /** Epoch ms the thread was created; children list in this order. */
  createdAt: number;
  isHidden: boolean;
  /** bb's unread flag: the thread has activity the user hasn't seen. */
  isUnread: boolean;
  /** How the thread came to exist under its parent; "fork" for a fork. */
  originKind: string | null;
  isPinned: boolean;
  /** Epoch ms the thread was pinned; null when unpinned. */
  pinnedAt: number | null;
  /** The user's manual pin order (ascending); null sorts after keyed pins. */
  pinSortKey: string | null;
  host: { id: string; name: string } | null;
}

/** The project fields the tree reads; PluginSidebarProject satisfies it. */
export interface TreeProject {
  id: string;
  name: string;
  /** bb's implicit personal project, which has no place in bb's project order. */
  isPersonal: boolean;
}

/** A thread in the tree with the threads spawned under it. */
export interface TreeNode<T> {
  thread: T;
  /** Epoch ms of the thread's own latest activity; `now` while it is busy. */
  activityAt: number;
  /** The newest `activityAt` in this node's subtree, itself included. */
  latestAt: number;
  /** Threads whose visible parent is this one, newest activity below each first. */
  children: TreeNode<T>[];
  /**
   * The thread has a parent that isn't in the list (archived or hidden), so it
   * shows at the top of its project instead of under that parent.
   */
  detached: boolean;
}

export interface TreeProjectGroup<T, P> {
  project: P;
  /** Distinct machine names the group's threads run on, sorted. */
  machines: string[];
  /** Top-level sessions: pinned first, then newest activity anywhere in the subtree. */
  sessions: TreeNode<T>[];
}

/**
 * The list's two blocks. A session sits in exactly one of them, so every
 * thread has one row (bb's numbered shortcuts and next/previous find rows by
 * thread id).
 */
export interface TreeBlocks<T, P> {
  /**
   * Projects with sessions active within the window, or running, working in
   * the background or waiting on the user now.
   */
  active: TreeProjectGroup<T, P>[];
  /** Projects with the remaining sessions. */
  all: TreeProjectGroup<T, P>[];
}

/** How recent a session's newest activity must be to list it under Active. */
export const ACTIVE_WINDOW_MS = 24 * 60 * 60 * 1000;

// The same busy set bb's list sorts first (see PluginSidebarThread.status).
const BUSY_STATUSES = new Set(["starting", "active", "stopping"]);

/**
 * `runtimeStatus` values in which a thread is running or about to run,
 * including the host-readiness states before a turn can start.
 */
export const RUNNING_STATUSES: ReadonlySet<string> = new Set([
  ...BUSY_STATUSES,
  "provisioning",
  "waiting-for-host",
]);

const isWaitingOnUser = (thread: TreeThread) =>
  thread.hasPendingInteraction || thread.indicator === "waiting-for-input";

export const hasBackgroundWork = (thread: TreeThread) =>
  thread.activity.workflows > 0 ||
  thread.activity.backgroundAgents > 0 ||
  thread.activity.backgroundCommands > 0;

/** Every thread in the node's subtree, the node's own first, depth first. */
export function subtreeThreads<T>(node: TreeNode<T>): T[] {
  return [node.thread, ...node.children.flatMap(subtreeThreads)];
}

/** Whether the thread is working now: running a turn or background work. */
export const isWorking = (thread: TreeThread): boolean =>
  RUNNING_STATUSES.has(thread.runtimeStatus) || hasBackgroundWork(thread);

/**
 * A session is active when anything in it ran within `windowMs` of `now`,
 * or runs, has background work or waits on the user now. Failures alone
 * don't hold a session here: an old failed worker ages into All like any
 * other thread, and its red mark rolls up to the session there.
 */
export function isActiveSession(
  session: TreeNode<TreeThread>,
  now: number,
  windowMs: number = ACTIVE_WINDOW_MS,
): boolean {
  return (
    session.latestAt >= now - windowMs ||
    subtreeThreads(session).some(
      (thread) => isWorking(thread) || isWaitingOnUser(thread),
    )
  );
}

/** Pinned first in bb's pin order; null when neither is pinned. */
function byPin(a: TreeThread, b: TreeThread): number | null {
  if (!a.isPinned && !b.isPinned) return null;
  if (a.isPinned !== b.isPinned) return a.isPinned ? -1 : 1;
  if (a.pinSortKey !== b.pinSortKey) {
    if (a.pinSortKey === null) return 1;
    if (b.pinSortKey === null) return -1;
    return a.pinSortKey < b.pinSortKey ? -1 : 1;
  }
  return (a.pinnedAt ?? 0) - (b.pinnedAt ?? 0);
}

/**
 * Sessions: pinned first, then newest activity anywhere in the session;
 * busy sessions tie at `now`, so ties fall to the newer session, then id,
 * which keeps the order stable across renders.
 */
const sessionOrder = (a: TreeNode<TreeThread>, b: TreeNode<TreeThread>) =>
  byPin(a.thread, b.thread) ??
  (b.latestAt - a.latestAt ||
    b.thread.createdAt - a.thread.createdAt ||
    a.thread.id.localeCompare(b.thread.id));

/**
 * Children: newest activity anywhere in the child's subtree first, as
 * sessions sort; busy children tie at `now` and fall to the newer thread,
 * then id, so the order is stable across renders.
 */
const childOrder = (a: TreeNode<TreeThread>, b: TreeNode<TreeThread>) =>
  b.latestAt - a.latestAt ||
  b.thread.createdAt - a.thread.createdAt ||
  a.thread.id.localeCompare(b.thread.id);

/**
 * Builds the thread tree from the visible threads and splits its sessions
 * (threads with no visible parent) into the Active and All blocks, each
 * grouped by project in `projects` order (bb's project order). Every thread
 * nests under its own parent at any depth. A thread whose parent isn't
 * visible becomes a session marked `detached`. Projects with no session in a
 * block are left out of it; so are threads whose project is not in
 * `projects`.
 */
export function buildTree<T extends TreeThread, P extends TreeProject>(
  threads: readonly T[],
  projects: readonly P[],
  now: number,
  windowMs: number = ACTIVE_WINDOW_MS,
): TreeBlocks<T, P> {
  const nodes = new Map<string, TreeNode<T>>();
  for (const thread of threads) {
    if (thread.isHidden) continue;
    const activityAt = BUSY_STATUSES.has(thread.status)
      ? now
      : thread.latestAttentionAt;
    nodes.set(thread.id, {
      thread,
      activityAt,
      latestAt: activityAt,
      children: [],
      detached: false,
    });
  }
  const roots: TreeNode<T>[] = [];
  for (const node of nodes.values()) {
    const parentId = node.thread.parentThreadId;
    const parent = parentId === null ? undefined : nodes.get(parentId);
    if (parent && !createsCycle(nodes, node, parent)) {
      parent.children.push(node);
    } else {
      node.detached = parentId !== null;
      roots.push(node);
    }
  }
  const settle = (node: TreeNode<T>): number => {
    for (const child of node.children) {
      node.latestAt = Math.max(node.latestAt, settle(child));
    }
    node.children.sort(childOrder);
    return node.latestAt;
  };
  for (const root of roots) settle(root);

  const projectById = new Map(projects.map((p) => [p.id, p]));
  const active = new Map<string, TreeNode<T>[]>();
  const rest = new Map<string, TreeNode<T>[]>();
  for (const root of roots) {
    if (!projectById.has(root.thread.projectId)) continue;
    const block = isActiveSession(root, now, windowMs) ? active : rest;
    const list = block.get(root.thread.projectId) ?? [];
    list.push(root);
    block.set(root.thread.projectId, list);
  }
  const groups = (block: Map<string, TreeNode<T>[]>) =>
    projects.flatMap((project): TreeProjectGroup<T, P>[] => {
      const sessions = block.get(project.id);
      if (!sessions) return [];
      sessions.sort(sessionOrder);
      const machines = new Set<string>();
      for (const session of sessions) {
        for (const thread of subtreeThreads(session)) {
          if (thread.host) machines.add(thread.host.name);
        }
      }
      return [{ project, machines: [...machines].sort(), sessions }];
    });
  return { active: groups(active), all: groups(rest) };
}

/** A session in a flat list, with the project it belongs to. */
export interface FlatSession<T, P> {
  project: P;
  session: TreeNode<T>;
}

/**
 * A block's sessions as one list across projects, in the same order sessions
 * take within a project (pinned first, then newest activity), not project by
 * project.
 */
export function flattenGroups<T extends TreeThread, P>(
  groups: readonly TreeProjectGroup<T, P>[],
): FlatSession<T, P>[] {
  return groups
    .flatMap((group) =>
      group.sessions.map((session) => ({ project: group.project, session })),
    )
    .sort((a, b) => sessionOrder(a.session, b.session));
}

/** Whether any thread in the session, itself or below, is unread. */
export const isUnreadSession = <T extends TreeThread>(session: TreeNode<T>) =>
  subtreeThreads(session).some((thread) => thread.isUnread);

/**
 * Splits sessions into those with something unread and the rest, keeping
 * their order within each part. Sessions whose root id is in `keepUnread`
 * stay with the unread ones even once read, so opening an unread session
 * doesn't move it out from under the pointer.
 */
export function splitByRead<S>(
  items: readonly S[],
  sessionOf: (item: S) => TreeNode<TreeThread>,
  keepUnread: ReadonlySet<string> = new Set(),
): { unread: S[]; read: S[] } {
  const unread: S[] = [];
  const read: S[] = [];
  for (const item of items) {
    const session = sessionOf(item);
    (isUnreadSession(session) || keepUnread.has(session.thread.id)
      ? unread
      : read
    ).push(item);
  }
  return { unread, read };
}

/** Whether hanging `node` under `parent` would close a loop of parents. */
function createsCycle<T extends TreeThread>(
  nodes: ReadonlyMap<string, TreeNode<T>>,
  node: TreeNode<T>,
  parent: TreeNode<T>,
): boolean {
  const seen = new Set<string>([node.thread.id]);
  for (
    let current: TreeNode<T> | undefined = parent;
    current;
    current =
      current.thread.parentThreadId === null
        ? undefined
        : nodes.get(current.thread.parentThreadId)
  ) {
    if (seen.has(current.thread.id)) return true;
    seen.add(current.thread.id);
  }
  return false;
}

/**
 * The ids of `threadId`'s visible ancestors, nearest first, following the
 * same parent links the tree nests by.
 */
export function ancestorIds(
  threads: readonly Pick<TreeThread, "id" | "parentThreadId" | "isHidden">[],
  threadId: string,
): string[] {
  const byId = new Map(
    threads.filter((t) => !t.isHidden).map((t) => [t.id, t]),
  );
  const out: string[] = [];
  const seen = new Set([threadId]);
  for (
    let parentId = byId.get(threadId)?.parentThreadId ?? null;
    parentId !== null && byId.has(parentId) && !seen.has(parentId);
    parentId = byId.get(parentId)!.parentThreadId
  ) {
    seen.add(parentId);
    out.push(parentId);
  }
  return out;
}

/** A project move as bb's `projects.reorder` takes it. */
export interface ProjectMove {
  /** Every project id, in the order after the move. */
  order: string[];
  /** The nearest non-personal project before the moved one, else null. */
  previousProjectId: string | null;
  /** The nearest non-personal project after the moved one, else null. */
  nextProjectId: string | null;
}

/**
 * Moves `projectId` to just before or after `targetId` in `projects` (bb's
 * project order). The neighbours skip the personal project, which bb keeps
 * out of its order. Null when the order would not change.
 */
export function moveProject(
  projects: readonly Pick<TreeProject, "id" | "isPersonal">[],
  projectId: string,
  targetId: string,
  placement: "before" | "after",
): ProjectMove | null {
  if (projectId === targetId) return null;
  const rest = projects.filter((project) => project.id !== projectId);
  const moved = projects.find((project) => project.id === projectId)!;
  const at =
    rest.findIndex((project) => project.id === targetId) +
    (placement === "after" ? 1 : 0);
  const next = [...rest.slice(0, at), moved, ...rest.slice(at)];
  if (next.every((project, i) => project === projects[i])) return null;
  const neighbour = (side: readonly Pick<TreeProject, "id" | "isPersonal">[]) =>
    side.find((project) => !project.isPersonal)?.id ?? null;
  return {
    order: next.map((project) => project.id),
    previousProjectId: neighbour(next.slice(0, at).reverse()),
    nextProjectId: neighbour(next.slice(at + 1)),
  };
}

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

/**
 * How strong a session's recency rail is, from 1 (active within the hour,
 * or busy now) fading smoothly to 0.08 at a week and beyond. Log-scaled, so
 * the first hours fade faster than the last days.
 */
export function railStrength(at: number, now: number): number {
  const age = now - at;
  if (age <= HOUR_MS) return 1;
  const t = Math.min(1, Math.log(age / HOUR_MS) / Math.log(7 * 24));
  return Math.round((1 - 0.92 * t) * 100) / 100;
}

export type AgeBucket = "pinned" | "today" | "yesterday" | "week" | "older";

export const AGE_BUCKET_LABELS: Record<AgeBucket, string> = {
  pinned: "Pinned",
  today: "Today",
  yesterday: "Yesterday",
  week: "This week",
  older: "Older",
};

const BUCKET_ORDER: readonly AgeBucket[] = [
  "pinned",
  "today",
  "yesterday",
  "week",
  "older",
];

/**
 * Which calendar bucket `at` falls in, in local time: since midnight today,
 * the day before, the five days before that (a week back in all), or older.
 */
export function ageBucket(
  at: number,
  now: number,
): Exclude<AgeBucket, "pinned"> {
  const midnight = new Date(now);
  midnight.setHours(0, 0, 0, 0);
  const today = midnight.getTime();
  const dayBefore = (days: number) => {
    const date = new Date(today);
    date.setDate(date.getDate() - days);
    return date.getTime();
  };
  if (at >= today) return "today";
  if (at >= dayBefore(1)) return "yesterday";
  if (at >= dayBefore(6)) return "week";
  return "older";
}

/**
 * Sessions under time headings: pinned ones first, then by the bucket of the
 * session's newest activity. Each bucket keeps the items' order; empty
 * buckets are left out.
 */
export function bucketSessions<S>(
  items: readonly S[],
  sessionOf: (item: S) => TreeNode<TreeThread>,
  now: number,
): { bucket: AgeBucket; items: S[] }[] {
  const byBucket = new Map<AgeBucket, S[]>();
  for (const item of items) {
    const session = sessionOf(item);
    const bucket = session.thread.isPinned
      ? "pinned"
      : ageBucket(session.latestAt, now);
    byBucket.set(bucket, [...(byBucket.get(bucket) ?? []), item]);
  }
  return BUCKET_ORDER.flatMap((bucket) => {
    const list = byBucket.get(bucket);
    return list ? [{ bucket, items: list }] : [];
  });
}

/** Compact age of `at` relative to `now`: "now", "5m", "3h", "2d", "6w". */
export function formatAge(at: number, now: number): string {
  const minutes = Math.floor((now - at) / 60_000);
  if (minutes < 1) return "now";
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days}d`;
  return `${Math.floor(days / 7)}w`;
}
