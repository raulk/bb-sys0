import assert from "node:assert/strict";
import { test } from "node:test";
import {
  ACTIVE_WINDOW_MS,
  ancestorIds,
  buildTree,
  ageBucket,
  railStrength,
  bucketSessions,
  flattenGroups,
  splitByRead,
  formatAge,
  isActiveSession,
  moveProject,
  subtreeThreads,
  type TreeNode,
  type TreeProject,
  type TreeProjectGroup,
  type TreeThread,
} from "./tree.ts";

const NOW = 10 * ACTIVE_WINDOW_MS;
/** Inside the Active window. */
const RECENT = NOW - 1_000;
/** Outside it. */
const OLD = NOW - 2 * ACTIVE_WINDOW_MS;

let created = 0;
function thread(id: string, overrides: Partial<TreeThread> = {}): TreeThread {
  return {
    id,
    projectId: "p1",
    parentThreadId: null,
    status: "idle",
    runtimeStatus: "idle",
    hasPendingInteraction: false,
    indicator: "none",
    activity: { workflows: 0, backgroundAgents: 0, backgroundCommands: 0 },
    latestAttentionAt: OLD,
    createdAt: ++created,
    isHidden: false,
    isUnread: false,
    originKind: null,
    isPinned: false,
    pinnedAt: null,
    pinSortKey: null,
    host: { id: "h1", name: "laptop" },
    ...overrides,
  };
}

const projects: TreeProject[] = [
  { id: "p1", name: "One", isPersonal: false },
  { id: "p2", name: "Two", isPersonal: false },
  { id: "p3", name: "Empty", isPersonal: false },
];

/** A node as nested ids: "a" for a leaf, ["a", [...children]] otherwise. */
type Shape = string | [string, Shape[]];
const shape = (node: TreeNode<TreeThread>): Shape =>
  node.children.length === 0
    ? node.thread.id
    : [node.thread.id, node.children.map(shape)];
const shapes = (groups: TreeProjectGroup<TreeThread, TreeProject>[]) =>
  groups.map((group) => ({
    project: group.project.id,
    sessions: group.sessions.map(shape),
  }));

test("nests every thread under its own parent, at any depth", () => {
  const { all } = buildTree(
    [
      thread("root"),
      thread("lead-a", { parentThreadId: "root" }),
      thread("lead-b", { parentThreadId: "root" }),
      thread("worker-a1", { parentThreadId: "lead-a" }),
      thread("worker-b1", { parentThreadId: "lead-b" }),
      thread("worker-a2", { parentThreadId: "lead-a" }),
      thread("deep", { parentThreadId: "worker-a2" }),
    ],
    projects,
    NOW,
  );
  // Equal activity everywhere: newer threads first.
  assert.deepEqual(shapes(all), [
    {
      project: "p1",
      sessions: [
        [
          "root",
          [
            ["lead-b", ["worker-b1"]],
            ["lead-a", [["worker-a2", ["deep"]], "worker-a1"]],
          ],
        ],
      ],
    },
  ]);
});

test("lists children by the newest activity anywhere below them", () => {
  const { active } = buildTree(
    [
      thread("root"),
      thread("old", { parentThreadId: "root", createdAt: 1 }),
      thread("recent", { parentThreadId: "root", createdAt: 2, latestAttentionAt: RECENT }),
      thread("busy", { parentThreadId: "root", createdAt: 3, status: "active" }),
      thread("quiet-lead", { parentThreadId: "root", createdAt: 4 }),
      thread("busy-worker", { parentThreadId: "quiet-lead", createdAt: 5, status: "active" }),
    ],
    projects,
    NOW,
  );
  // Busy rows tie at now; the newer thread goes first.
  assert.deepEqual(shapes(active)[0]!.sessions, [
    ["root", [["quiet-lead", ["busy-worker"]], "busy", "recent", "old"]],
  ]);
});

test("sorts sessions by the newest activity anywhere below them, pinned first", () => {
  const { all } = buildTree(
    [
      thread("quiet", { latestAttentionAt: OLD + 10 }),
      thread("deep-busy-ish", { latestAttentionAt: OLD }),
      thread("child", { parentThreadId: "deep-busy-ish", latestAttentionAt: OLD + 5 }),
      thread("grandchild", { parentThreadId: "child", latestAttentionAt: OLD + 20 }),
      thread("pinned-late", { isPinned: true, pinnedAt: 2 }),
      thread("pinned-keyed", { isPinned: true, pinnedAt: 9, pinSortKey: "a" }),
    ],
    projects,
    NOW,
  );
  assert.deepEqual(
    all[0]!.sessions.map((s) => s.thread.id),
    ["pinned-keyed", "pinned-late", "deep-busy-ish", "quiet"],
  );
  assert.equal(all[0]!.sessions[2]!.latestAt, OLD + 20);
});

test("splits sessions into Active and All, each once", () => {
  const { active, all } = buildTree(
    [
      thread("recent", { latestAttentionAt: RECENT }),
      thread("old"),
      thread("old-root-recent-child"),
      thread("recent-child", { parentThreadId: "old-root-recent-child", latestAttentionAt: RECENT }),
      thread("old-other", { projectId: "p2" }),
    ],
    projects,
    NOW,
  );
  assert.deepEqual(shapes(active), [
    { project: "p1", sessions: [["old-root-recent-child", ["recent-child"]], "recent"] },
  ]);
  assert.deepEqual(shapes(all), [
    { project: "p1", sessions: ["old"] },
    { project: "p2", sessions: ["old-other"] },
  ]);
});

test("counts a session active when anything in it runs, works in the background or waits on you, however old", () => {
  const session = (sub: Partial<TreeThread>) =>
    buildTree(
      [thread("s"), thread("child", { parentThreadId: "s", ...sub })],
      projects,
      NOW,
    );
  const isActive = (sub: Partial<TreeThread>) =>
    isActiveSession(
      [...session(sub).active, ...session(sub).all][0]!.sessions[0]!,
      NOW,
    );
  assert.equal(isActive({}), false);
  for (const runtimeStatus of ["starting", "active", "stopping", "provisioning", "waiting-for-host"]) {
    assert.equal(isActive({ runtimeStatus }), true, runtimeStatus);
  }
  assert.equal(isActive({ hasPendingInteraction: true }), true);
  assert.equal(isActive({ indicator: "waiting-for-input" }), true);
  // An old failure alone ages into All.
  assert.equal(isActive({ status: "error" }), false);
  assert.equal(isActive({ indicator: "unread-error" }), false);
  assert.equal(isActive({ indicator: "queued-failed" }), false);
  for (const work of ["workflows", "backgroundAgents", "backgroundCommands"]) {
    assert.equal(
      isActive({ activity: { workflows: 0, backgroundAgents: 0, backgroundCommands: 0, [work]: 1 } }),
      true,
      work,
    );
  }
});

test("counts a busy thread as active now", () => {
  const { active } = buildTree(
    [thread("busy", { status: "active", latestAttentionAt: OLD })],
    projects,
    NOW,
  );
  assert.equal(active[0]!.sessions[0]!.activityAt, NOW);
});

test("shows a thread whose parent is absent as a detached session", () => {
  const { all } = buildTree(
    [
      thread("orphan", { parentThreadId: "archived" }),
      thread("under-hidden", { parentThreadId: "hidden" }),
      thread("hidden", { isHidden: true }),
      thread("root"),
    ],
    projects,
    NOW,
  );
  const detached = Object.fromEntries(
    all[0]!.sessions.map((s) => [s.thread.id, s.detached]),
  );
  assert.deepEqual(detached, { orphan: true, "under-hidden": true, root: false });
});

test("survives a loop of parents", () => {
  const { all } = buildTree(
    [thread("a", { parentThreadId: "b" }), thread("b", { parentThreadId: "a" })],
    projects,
    NOW,
  );
  assert.equal(all[0]!.sessions.flatMap(subtreeThreads).length, 2);
});

test("names each machine the group's threads run on, and keeps bb's project order", () => {
  const { all } = buildTree(
    [
      thread("a", { projectId: "p2", host: { id: "h2", name: "server" } }),
      thread("b", { projectId: "p2", parentThreadId: "a", host: { id: "h1", name: "laptop" } }),
      thread("c", { host: null }),
    ],
    [projects[1]!, projects[0]!],
    NOW,
  );
  assert.deepEqual(
    all.map((g) => [g.project.id, g.machines]),
    [
      ["p2", ["laptop", "server"]],
      ["p1", []],
    ],
  );
});

test("leaves out projects without visible threads", () => {
  const { active, all } = buildTree(
    [thread("a"), thread("hidden", { projectId: "p2", isHidden: true })],
    projects,
    NOW,
  );
  assert.deepEqual(active, []);
  assert.deepEqual(shapes(all), [{ project: "p1", sessions: ["a"] }]);
});

test("lists subtrees and finds ancestors", () => {
  const threads = [
    thread("r", { runtimeStatus: "active" }),
    thread("c1", { parentThreadId: "r", latestAttentionAt: OLD + 2 }),
    thread("c2", { parentThreadId: "r", runtimeStatus: "active", latestAttentionAt: OLD + 3 }),
    thread("g", {
      parentThreadId: "c1",
      activity: { workflows: 0, backgroundAgents: 1, backgroundCommands: 0 },
    }),
    thread("w", { parentThreadId: "c1", hasPendingInteraction: true }),
  ];
  const root = buildTree(threads, projects, NOW).active[0]!.sessions[0]!;
  assert.deepEqual(
    subtreeThreads(root).map((t) => t.id).sort(),
    ["c1", "c2", "g", "r", "w"],
  );
  assert.deepEqual(ancestorIds(threads, "g"), ["c1", "r"]);
  assert.deepEqual(ancestorIds(threads, "r"), []);
});

test("flattens a block across projects in session order", () => {
  const { all } = buildTree(
    [
      thread("a1", { latestAttentionAt: OLD + 1 }),
      thread("a2", { latestAttentionAt: OLD + 4 }),
      thread("b1", { projectId: "p2", latestAttentionAt: OLD + 3 }),
      thread("b2", { projectId: "p2", latestAttentionAt: OLD, isPinned: true, pinnedAt: 1 }),
      thread("child", { parentThreadId: "a1", latestAttentionAt: OLD + 5 }),
    ],
    projects,
    NOW,
  );
  const flat = flattenGroups(all);
  // Pinned first, then newest activity anywhere in the session (a1 via its child).
  assert.deepEqual(
    flat.map(({ project, session }) => `${project.id}/${session.thread.id}`),
    ["p2/b2", "p1/a1", "p1/a2", "p2/b1"],
  );
  assert.deepEqual(flat[1]!.session.children.map((c) => c.thread.id), ["child"]);
});

test("splits sessions into unread and read, keeping order", () => {
  const { all } = buildTree(
    [
      thread("a", { latestAttentionAt: OLD + 4 }),
      thread("b", { latestAttentionAt: OLD + 3 }),
      thread("b-child", { parentThreadId: "b", isUnread: true, latestAttentionAt: OLD + 1 }),
      thread("c", { latestAttentionAt: OLD + 2, isUnread: true }),
      thread("d", { latestAttentionAt: OLD + 1 }),
    ],
    projects,
    NOW,
  );
  const sessions = all[0]!.sessions;
  const ids = (list: typeof sessions) => list.map((s) => s.thread.id);
  const split = splitByRead(sessions, (s) => s);
  // An unread child marks its whole session unread.
  assert.deepEqual(ids(split.unread), ["b", "c"]);
  assert.deepEqual(ids(split.read), ["a", "d"]);
  // A held session stays above the line once read.
  const held = splitByRead(sessions, (s) => s, new Set(["d"]));
  assert.deepEqual(ids(held.unread), ["b", "c", "d"]);
});

test("rail fades smoothly with idle time", () => {
  const H = 3_600_000;
  assert.equal(railStrength(NOW - 10 * 60_000, NOW), 1);
  const day = railStrength(NOW - 24 * H, NOW);
  const threeDays = railStrength(NOW - 72 * H, NOW);
  assert.ok(day < 1 && threeDays < day && threeDays > 0.08);
  assert.equal(railStrength(NOW - 7 * 24 * H, NOW), 0.08);
  assert.equal(railStrength(NOW - 60 * 24 * H, NOW), 0.08);
});

test("buckets by local calendar day", () => {
  const now = new Date(2026, 10, 25, 10, 0).getTime(); // Wed 10:00
  const at = (day: number, hour: number) =>
    new Date(2026, 10, day, hour, 0).getTime();
  assert.equal(ageBucket(at(25, 0), now), "today");
  assert.equal(ageBucket(at(24, 23), now), "yesterday");
  assert.equal(ageBucket(at(24, 0), now), "yesterday");
  assert.equal(ageBucket(at(23, 23), now), "week");
  assert.equal(ageBucket(at(19, 0), now), "week");
  assert.equal(ageBucket(at(18, 23), now), "older");
});

test("groups sessions under time headings, pinned first", () => {
  const now = new Date(2026, 10, 25, 10, 0).getTime();
  const day = 24 * 3_600_000;
  const { all, active } = buildTree(
    [
      thread("today", { latestAttentionAt: now - 60_000 }),
      thread("old", { latestAttentionAt: now - 30 * day }),
      thread("pinned-old", { latestAttentionAt: now - 30 * day, isPinned: true, pinnedAt: 1 }),
      thread("yesterday", { latestAttentionAt: now - day }),
    ],
    projects,
    now,
  );
  const sessions = [...active, ...all].flatMap((g) => g.sessions);
  assert.deepEqual(
    bucketSessions(sessions, (s) => s, now).map(({ bucket, items }) => [
      bucket,
      items.map((s) => s.thread.id),
    ]),
    [
      ["pinned", ["pinned-old"]],
      ["today", ["today"]],
      ["yesterday", ["yesterday"]],
      ["older", ["old"]],
    ],
  );
});

test("formats ages compactly", () => {
  assert.equal(formatAge(NOW, NOW), "now");
  assert.equal(formatAge(NOW - 5 * 60_000, NOW), "5m");
  assert.equal(formatAge(NOW - 3 * 3_600_000, NOW), "3h");
});

const ordered = [
  { id: "me", isPersonal: true },
  { id: "a", isPersonal: false },
  { id: "b", isPersonal: false },
  { id: "c", isPersonal: false },
];

test("moves a project before or after another, naming its new neighbours", () => {
  assert.deepEqual(moveProject(ordered, "c", "a", "before"), {
    order: ["me", "c", "a", "b"],
    previousProjectId: null,
    nextProjectId: "a",
  });
  assert.deepEqual(moveProject(ordered, "a", "b", "after"), {
    order: ["me", "b", "a", "c"],
    previousProjectId: "b",
    nextProjectId: "c",
  });
  assert.deepEqual(moveProject(ordered, "a", "c", "after"), {
    order: ["me", "b", "c", "a"],
    previousProjectId: "c",
    nextProjectId: null,
  });
});

test("skips the personal project when naming neighbours", () => {
  const personalBetween = [ordered[1]!, ordered[0]!, ordered[2]!, ordered[3]!];
  assert.deepEqual(moveProject(personalBetween, "c", "b", "before"), {
    order: ["a", "me", "c", "b"],
    previousProjectId: "a",
    nextProjectId: "b",
  });
});

test("a move that keeps the order is no move", () => {
  assert.equal(moveProject(ordered, "a", "a", "before"), null);
  assert.equal(moveProject(ordered, "a", "b", "before"), null);
  assert.equal(moveProject(ordered, "b", "a", "after"), null);
});
