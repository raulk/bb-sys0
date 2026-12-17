// Workstreams and Focus: the user's own buckets and order on top of the agent
// tree. Pure so it runs under `node --test`; server.ts stores the document and
// applies operations to it, app.tsx places the tree with it.
//
// One row per thread still holds (bb's shortcuts find rows by thread id): a
// session lives in exactly one place. A focused session or workstream leaves
// Active/All; a session in a workstream leaves its project's loose sessions.
// Membership is per root session, so sub-agents follow their session.
//
// Ids the tree doesn't show (archived, hidden, another project) are ignored,
// never pruned, so unarchiving a session puts it back where it was.

import type { TreeBlocks, TreeNode, TreeProject, TreeProjectGroup } from "./tree.ts";

export interface Workstream {
  id: string;
  projectId: string;
  name: string;
  /** Epoch ms the workstream was archived (with its sessions); null while live. */
  archivedAt: number | null;
}

/** A Focus entry: a whole workstream or one session. */
export type FocusKey = `ws:${string}` | `t:${string}`;

export interface LayoutDoc {
  version: 1;
  /** Every workstream; array order is the order within its project. */
  workstreams: Workstream[];
  /** Root thread id → the workstream it belongs to. */
  members: Record<string, string>;
  /** Focus, top to bottom. */
  focus: FocusKey[];
  /** Manual session order per workstream id, top to bottom. */
  order: Record<string, string[]>;
}

/** The realtime channel the server broadcasts each new document on. */
export const LAYOUT_CHANNEL = "layout";

export const EMPTY_LAYOUT: LayoutDoc = {
  version: 1,
  workstreams: [],
  members: {},
  focus: [],
  order: {},
};

export const wsKey = (id: string): FocusKey => `ws:${id}`;
export const threadKey = (id: string): FocusKey => `t:${id}`;

/** One change to the document. `before` places the item above that one; null or unknown puts it last. */
export type LayoutOp =
  | {
      op: "createWorkstream";
      id: string;
      projectId: string;
      name: string;
      /** Sessions to move in straight away. */
      threadIds?: string[];
    }
  | { op: "renameWorkstream"; id: string; name: string }
  /** Ungroups: its sessions go back to their project's loose sessions. */
  | { op: "deleteWorkstream"; id: string }
  /** Marks it archived; the server archives its sessions first. */
  | { op: "archiveWorkstream"; id: string; at: number }
  | { op: "moveWorkstream"; id: string; before: string | null }
  /** Moves a session into a workstream (null: out of any) at `before`. */
  | { op: "assign"; threadId: string; workstreamId: string | null; before?: string | null }
  | { op: "focusAdd"; key: FocusKey; before?: FocusKey | null }
  | { op: "focusRemove"; key: FocusKey };

/** The operations a client sends; archiving goes through the server's own call. */
export type ClientOp = Exclude<LayoutOp, { op: "archiveWorkstream" }>;

/** `list` with `item` moved (or added) to just above `before`, else last. */
function placeBefore<T>(list: readonly T[], item: T, before: T | null | undefined): T[] {
  const rest = list.filter((x) => x !== item);
  const at = before == null ? -1 : rest.indexOf(before);
  return at < 0 ? [...rest, item] : [...rest.slice(0, at), item, ...rest.slice(at)];
}

/**
 * The document after `op`. Returns the same object when nothing changes, so
 * callers can skip a write. Operations on unknown workstreams are no-ops.
 */
export function applyOp(doc: LayoutDoc, op: LayoutOp): LayoutDoc {
  const ws = (id: string) => doc.workstreams.find((w) => w.id === id);
  switch (op.op) {
    case "createWorkstream": {
      if (ws(op.id)) return doc;
      const name = op.name.trim();
      if (!name) return doc;
      let next: LayoutDoc = {
        ...doc,
        workstreams: [
          ...doc.workstreams,
          { id: op.id, projectId: op.projectId, name, archivedAt: null },
        ],
      };
      for (const threadId of op.threadIds ?? []) {
        next = applyOp(next, { op: "assign", threadId, workstreamId: op.id });
      }
      return next;
    }
    case "renameWorkstream": {
      const name = op.name.trim();
      const w = ws(op.id);
      if (!w || !name || w.name === name) return doc;
      return {
        ...doc,
        workstreams: doc.workstreams.map((x) => (x.id === op.id ? { ...x, name } : x)),
      };
    }
    case "deleteWorkstream": {
      if (!ws(op.id)) return doc;
      const { [op.id]: _dropped, ...order } = doc.order;
      return {
        ...doc,
        workstreams: doc.workstreams.filter((x) => x.id !== op.id),
        members: Object.fromEntries(
          Object.entries(doc.members).filter(([, w]) => w !== op.id),
        ),
        focus: doc.focus.filter((k) => k !== wsKey(op.id)),
        order,
      };
    }
    case "archiveWorkstream": {
      const w = ws(op.id);
      if (!w || w.archivedAt !== null) return doc;
      return {
        ...doc,
        workstreams: doc.workstreams.map((x) =>
          x.id === op.id ? { ...x, archivedAt: op.at } : x,
        ),
        focus: doc.focus.filter((k) => k !== wsKey(op.id)),
      };
    }
    case "moveWorkstream": {
      const w = ws(op.id);
      if (!w) return doc;
      const before = op.before === null ? null : (ws(op.before) ?? null);
      const next = placeBefore(doc.workstreams, w, before);
      return next.every((x, i) => x === doc.workstreams[i]) ? doc : { ...doc, workstreams: next };
    }
    case "assign": {
      const from = doc.members[op.threadId] ?? null;
      const to = op.workstreamId;
      if (to !== null && !ws(to)) return doc;
      const members = { ...doc.members };
      const order = { ...doc.order };
      if (from !== null && from !== to) {
        order[from] = (order[from] ?? []).filter((id) => id !== op.threadId);
      }
      if (to === null) {
        if (from === null) return doc;
        delete members[op.threadId];
        return { ...doc, members, order };
      }
      members[op.threadId] = to;
      const current = order[to] ?? [];
      // Joining a workstream without a place puts the session on top.
      order[to] =
        op.before === undefined
          ? from === to
            ? current
            : [op.threadId, ...current.filter((id) => id !== op.threadId)]
          : placeBefore(current, op.threadId, op.before);
      if (from === to && order[to].every((id, i) => id === current[i])) return doc;
      // A session that joins a workstream leaves Focus as a loose session.
      const focus = doc.focus.filter((k) => k !== threadKey(op.threadId));
      return { ...doc, members, order, focus };
    }
    case "focusAdd": {
      const next = placeBefore(doc.focus, op.key, op.before ?? null);
      return next.every((k, i) => k === doc.focus[i]) && next.length === doc.focus.length
        ? doc
        : { ...doc, focus: next };
    }
    case "focusRemove": {
      if (!doc.focus.includes(op.key)) return doc;
      return { ...doc, focus: doc.focus.filter((k) => k !== op.key) };
    }
  }
}

/** Reads a stored value as a document, dropping anything malformed. */
export function parseLayout(value: unknown): LayoutDoc {
  if (!value || typeof value !== "object") return EMPTY_LAYOUT;
  const v = value as Partial<LayoutDoc>;
  const strings = (x: unknown): string[] =>
    Array.isArray(x) ? x.filter((s): s is string => typeof s === "string") : [];
  const record = (x: unknown): Record<string, unknown> =>
    x && typeof x === "object" && !Array.isArray(x) ? (x as Record<string, unknown>) : {};
  return {
    version: 1,
    workstreams: (Array.isArray(v.workstreams) ? v.workstreams : []).flatMap((w) =>
      w && typeof w.id === "string" && typeof w.projectId === "string" && typeof w.name === "string"
        ? [{
            id: w.id,
            projectId: w.projectId,
            name: w.name,
            archivedAt: typeof w.archivedAt === "number" ? w.archivedAt : null,
          }]
        : [],
    ),
    members: Object.fromEntries(
      Object.entries(record(v.members)).filter(([, w]) => typeof w === "string"),
    ) as Record<string, string>,
    focus: strings(v.focus).filter((k): k is FocusKey => k.startsWith("ws:") || k.startsWith("t:")),
    order: Object.fromEntries(
      Object.entries(record(v.order)).map(([k, list]) => [k, strings(list)]),
    ),
  };
}

// ---- Placement ----------------------------------------------------------

export interface WorkstreamGroup<T> {
  workstream: Workstream;
  /** Its visible sessions in the user's order. */
  sessions: TreeNode<T>[];
}

/** A project's section: its workstreams, then its loose sessions. */
export interface PlacedProjectGroup<T, P> extends TreeProjectGroup<T, P> {
  workstreams: WorkstreamGroup<T>[];
}

export type FocusItem<T, P> =
  | { kind: "session"; key: FocusKey; project: P; session: TreeNode<T> }
  | { kind: "workstream"; key: FocusKey; project: P; group: WorkstreamGroup<T> };

export interface PlacedBlocks<T, P> {
  focus: FocusItem<T, P>[];
  active: PlacedProjectGroup<T, P>[];
  all: PlacedProjectGroup<T, P>[];
}

/**
 * Sessions in `ids` order; sessions missing from `ids` (new members, or a
 * document from another device) go first, in the order they came.
 */
function inOrder<T extends { id: string }>(
  sessions: readonly TreeNode<T>[],
  ids: readonly string[],
): TreeNode<T>[] {
  const rank = new Map(ids.map((id, i) => [id, i]));
  const unranked = sessions.filter((s) => !rank.has(s.thread.id));
  const ranked = sessions
    .filter((s) => rank.has(s.thread.id))
    .sort((a, b) => rank.get(a.thread.id)! - rank.get(b.thread.id)!);
  return [...unranked, ...ranked];
}

/**
 * Places the tree's sessions with the document: Focus first, in the user's
 * order; then Active and All as the tree split them, each project listing its
 * workstreams (in the user's order) before its loose sessions. A workstream
 * moves as a unit: it sits in Active when any of its sessions is there, else
 * in All. A live workstream with no visible session still shows under Active,
 * so it can take drops. `projects` is bb's project order.
 */
export function placeLayout<T extends { id: string; projectId: string }, P extends TreeProject>(
  tree: TreeBlocks<T, P>,
  projects: readonly P[],
  doc: LayoutDoc,
): PlacedBlocks<T, P> {
  const live = new Map(
    doc.workstreams.filter((w) => w.archivedAt === null).map((w) => [w.id, w]),
  );
  const projectById = new Map(projects.map((p) => [p.id, p]));
  const inActive = new Set<string>();
  const sessions = new Map<string, TreeNode<T>>();
  for (const [block, groups] of [["active", tree.active], ["all", tree.all]] as const) {
    for (const group of groups) {
      for (const session of group.sessions) {
        sessions.set(session.thread.id, session);
        if (block === "active") inActive.add(session.thread.id);
      }
    }
  }
  /** The live workstream a session belongs to, in its own project. */
  const memberOf = (session: TreeNode<T>) => {
    const w = live.get(doc.members[session.thread.id] ?? "");
    return w && w.projectId === session.thread.projectId ? w : undefined;
  };
  const byWorkstream = new Map<string, TreeNode<T>[]>();
  for (const session of sessions.values()) {
    const w = memberOf(session);
    if (w) byWorkstream.set(w.id, [...(byWorkstream.get(w.id) ?? []), session]);
  }
  const groupOf = (w: Workstream): WorkstreamGroup<T> => ({
    workstream: w,
    sessions: inOrder(byWorkstream.get(w.id) ?? [], doc.order[w.id] ?? []),
  });

  // Focus, skipping keys the tree can't show.
  const focus: FocusItem<T, P>[] = [];
  const focusedThreads = new Set<string>();
  const focusedWorkstreams = new Set<string>();
  for (const key of doc.focus) {
    if (key.startsWith("ws:")) {
      const w = live.get(key.slice(3));
      const project = w && projectById.get(w.projectId);
      if (!w || !project || focusedWorkstreams.has(w.id)) continue;
      focusedWorkstreams.add(w.id);
      focus.push({ kind: "workstream", key, project, group: groupOf(w) });
    } else {
      const session = sessions.get(key.slice(2));
      const project = session && projectById.get(session.thread.projectId);
      if (!session || !project || focusedThreads.has(session.thread.id)) continue;
      // A session inside a focused workstream already shows there.
      const w = memberOf(session);
      if (w && doc.focus.includes(wsKey(w.id))) continue;
      focusedThreads.add(session.thread.id);
      focus.push({ kind: "session", key, project, session });
    }
  }
  // A focused session leaves its workstream's group everywhere else.
  for (const item of focus) {
    if (item.kind === "workstream") {
      item.group.sessions = item.group.sessions.filter((s) => !focusedThreads.has(s.thread.id));
    }
  }

  const blocks = { active: new Map<string, PlacedProjectGroup<T, P>>(), all: new Map<string, PlacedProjectGroup<T, P>>() };
  const groupFor = (block: "active" | "all", project: P, source?: TreeProjectGroup<T, P>) => {
    let g = blocks[block].get(project.id);
    if (!g) {
      g = { project, machines: source?.machines ?? [], sessions: [], workstreams: [] };
      blocks[block].set(project.id, g);
    }
    return g;
  };
  // Loose sessions keep the tree's order within their block.
  for (const [block, groups] of [["active", tree.active], ["all", tree.all]] as const) {
    for (const source of groups) {
      const loose = source.sessions.filter(
        (s) => !focusedThreads.has(s.thread.id) && !memberOf(s),
      );
      if (loose.length) groupFor(block, source.project, source).sessions = loose;
    }
  }
  // Workstreams in the document's order, as units.
  for (const w of doc.workstreams) {
    if (w.archivedAt !== null || focusedWorkstreams.has(w.id)) continue;
    const project = projectById.get(w.projectId);
    if (!project) continue;
    const group = groupOf(w);
    group.sessions = group.sessions.filter((s) => !focusedThreads.has(s.thread.id));
    const block =
      group.sessions.length === 0 || group.sessions.some((s) => inActive.has(s.thread.id))
        ? "active"
        : "all";
    const source = tree[block].find((g) => g.project.id === project.id);
    groupFor(block, project, source).workstreams.push(group);
  }
  // Sections in bb's project order.
  const ordered = (block: "active" | "all") =>
    projects.flatMap((p) => {
      const g = blocks[block].get(p.id);
      return g && (g.sessions.length || g.workstreams.length) ? [g] : [];
    });
  return { focus, active: ordered("active"), all: ordered("all") };
}

/** Every root session id in a workstream group, for archiving it. */
export const workstreamThreadIds = <T extends { id: string }>(group: WorkstreamGroup<T>) =>
  group.sessions.map((s) => s.thread.id);
