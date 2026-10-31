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
  isHidden: boolean;
  host: { id: string; name: string } | null;
}

/** The project fields the tree reads; PluginSidebarProject satisfies it. */
export interface TreeProject {
  id: string;
  name: string;
}

export interface TreeAgent<T> {
  thread: T;
  /** Epoch ms; `now` while the thread is busy. */
  activityAt: number;
}

export interface TreeSession<T> extends TreeAgent<T> {
  /** Every descendant, flattened to one level, newest activity first. */
  subagents: TreeAgent<T>[];
  /**
   * Epoch ms the session was stashed, else null. A session in a group's
   * `sessions` with a stash time is one the stash released: something in it
   * needs the user, and the caller should clear the stored stash.
   */
  stashedAt: number | null;
}

export interface TreeProjectGroup<T, P> {
  project: P;
  /** Distinct machine names the project's threads run on, sorted. */
  machines: string[];
  /** Newest activity among `sessions`; stashed sessions never raise it. */
  activityAt: number;
  sessions: TreeSession<T>[];
  /** Stashed sessions, most recently stashed first. */
  stashed: TreeSession<T>[];
}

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

/** Waiting on the user, or failed work the user has not looked at. */
const needsUser = (thread: TreeThread) =>
  isWaitingOnUser(thread) ||
  thread.status === "error" ||
  thread.indicator === "unread-error" ||
  thread.indicator === "queued-failed";

const threadsOf = <T>(session: TreeSession<T>) => [
  session.thread,
  ...session.subagents.map((sub) => sub.thread),
];

/**
 * Only an inactive session may be stashed: none of its threads runs, waits
 * on the user, or has background work. Failed threads count as inactive.
 */
export function isInactive(session: TreeSession<TreeThread>): boolean {
  return threadsOf(session).every(
    (thread) =>
      !RUNNING_STATUSES.has(thread.runtimeStatus) &&
      !isWaitingOnUser(thread) &&
      thread.activity.workflows === 0 &&
      thread.activity.backgroundAgents === 0 &&
      thread.activity.backgroundCommands === 0,
  );
}

/**
 * A stash holds through ordinary activity and ends when one of the
 * session's threads needs the user because of something after the stash.
 */
const releasesStash = (session: TreeSession<TreeThread>, stashedAt: number) =>
  threadsOf(session).some(
    (thread) => needsUser(thread) && thread.latestAttentionAt > stashedAt,
  );

/** Newest activity first; ties break on id so the order is stable across renders. */
const newestFirst =
  <X extends { activityAt: number }>(id: (item: X) => string) =>
  (a: X, b: X) =>
    b.activityAt - a.activityAt || id(a).localeCompare(id(b));
const byThread = newestFirst<TreeAgent<TreeThread>>((item) => item.thread.id);

/**
 * Groups visible threads by project, then into sessions (threads with no
 * visible parent) carrying their flattened subagents. A session's and a
 * project's activity is the newest activity anywhere beneath it, and both
 * levels sort on it. Sessions in `stashedAt` (session id to stash time) go
 * to the group's `stashed` list unless the stash is released. Sessions in
 * `unread` (session ids whose stash hasn't been read yet) are left out with
 * their subagents, so a stashed session never shows in the list before its
 * stash is known. Projects with no session left are left out; so are threads
 * whose project is not in `projects`.
 */
export function buildTree<T extends TreeThread, P extends TreeProject>(
  threads: readonly T[],
  projects: readonly P[],
  now: number,
  stashedAt: ReadonlyMap<string, number>,
  unread: ReadonlySet<string>,
): TreeProjectGroup<T, P>[] {
  const visible = new Map(
    threads.filter((t) => !t.isHidden).map((t) => [t.id, t]),
  );
  const rootOf = (thread: T): T => {
    let current = thread;
    for (
      let parent = current.parentThreadId && visible.get(current.parentThreadId);
      parent;
      parent = current.parentThreadId && visible.get(current.parentThreadId)
    ) {
      current = parent;
    }
    return current;
  };
  const agent = (thread: T): TreeAgent<T> => ({
    thread,
    activityAt: BUSY_STATUSES.has(thread.status)
      ? now
      : thread.latestAttentionAt,
  });

  const sessions = new Map<string, TreeSession<T>>();
  const descendants: T[] = [];
  for (const thread of visible.values()) {
    if (rootOf(thread) === thread) {
      sessions.set(thread.id, {
        ...agent(thread),
        subagents: [],
        stashedAt: stashedAt.get(thread.id) ?? null,
      });
    } else {
      descendants.push(thread);
    }
  }
  for (const thread of descendants) {
    const session = sessions.get(rootOf(thread).id)!;
    const sub = agent(thread);
    session.subagents.push(sub);
    session.activityAt = Math.max(session.activityAt, sub.activityAt);
  }

  const groups = new Map<string, TreeProjectGroup<T, P>>();
  const projectById = new Map(projects.map((p) => [p.id, p]));
  for (const session of sessions.values()) {
    const project = projectById.get(session.thread.projectId);
    if (!project || unread.has(session.thread.id)) continue;
    let group = groups.get(project.id);
    if (!group) {
      group = {
        project,
        machines: [],
        activityAt: 0,
        sessions: [],
        stashed: [],
      };
      groups.set(project.id, group);
    }
    if (
      session.stashedAt !== null &&
      !releasesStash(session, session.stashedAt)
    ) {
      group.stashed.push(session);
    } else {
      group.sessions.push(session);
      group.activityAt = Math.max(group.activityAt, session.activityAt);
    }
  }

  for (const group of groups.values()) {
    const machines = new Set<string>();
    for (const session of [...group.sessions, ...group.stashed]) {
      session.subagents.sort(byThread);
      for (const thread of threadsOf(session)) {
        if (thread.host) machines.add(thread.host.name);
      }
    }
    group.sessions.sort(byThread);
    group.stashed.sort(
      (a, b) =>
        b.stashedAt! - a.stashedAt! || a.thread.id.localeCompare(b.thread.id),
    );
    group.machines = [...machines].sort();
  }
  return [...groups.values()].sort(
    newestFirst((group) => group.project.id),
  );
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
