import assert from "node:assert/strict";
import { test } from "node:test";
import {
  buildTree,
  isInactive,
  type TreeProject,
  type TreeThread,
} from "./tree.ts";

const NOW = 1_000_000;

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
    latestAttentionAt: 0,
    isHidden: false,
    host: { id: "h1", name: "laptop" },
    ...overrides,
  };
}

const projects: TreeProject[] = [
  { id: "p1", name: "One" },
  { id: "p2", name: "Two" },
  { id: "p3", name: "Empty" },
];

const NO_STASH: ReadonlyMap<string, number> = new Map();
const NO_UNREAD: ReadonlySet<string> = new Set();

const ids = (tree: ReturnType<typeof buildTree<TreeThread, TreeProject>>) =>
  tree.map((group) => ({
    project: group.project.id,
    sessions: group.sessions.map((session) => [
      session.thread.id,
      session.subagents.map((sub) => sub.thread.id),
    ]),
  }));

test("leaves out projects without visible threads", () => {
  const tree = buildTree(
    [thread("a"), thread("hidden", { projectId: "p2", isHidden: true })],
    projects,
    NOW,
    NO_STASH,
    NO_UNREAD,
  );
  assert.deepEqual(ids(tree), [{ project: "p1", sessions: [["a", []]] }]);
});

test("sorts sessions by the latest activity of themselves and their subagents", () => {
  const tree = buildTree(
    [
      thread("old-root", { latestAttentionAt: 10 }),
      thread("old-root-child", {
        parentThreadId: "old-root",
        latestAttentionAt: 500,
      }),
      thread("new-root", { latestAttentionAt: 300 }),
    ],
    projects,
    NOW,
    NO_STASH,
    NO_UNREAD,
  );
  assert.deepEqual(ids(tree)[0]!.sessions, [
    ["old-root", ["old-root-child"]],
    ["new-root", []],
  ]);
  assert.equal(tree[0]!.sessions[0]!.activityAt, 500);
});

test("flattens nested subagents one level under their session, newest first", () => {
  const tree = buildTree(
    [
      thread("root", { latestAttentionAt: 1 }),
      thread("child", { parentThreadId: "root", latestAttentionAt: 20 }),
      thread("grandchild", { parentThreadId: "child", latestAttentionAt: 30 }),
    ],
    projects,
    NOW,
    NO_STASH,
    NO_UNREAD,
  );
  assert.deepEqual(ids(tree)[0]!.sessions, [["root", ["grandchild", "child"]]]);
});

test("counts a busy thread as active now", () => {
  const tree = buildTree(
    [
      thread("idle", { latestAttentionAt: 900 }),
      thread("busy", { latestAttentionAt: 5, status: "active" }),
    ],
    projects,
    NOW,
    NO_STASH,
    NO_UNREAD,
  );
  assert.deepEqual(
    tree[0]!.sessions.map((s) => [s.thread.id, s.activityAt]),
    [
      ["busy", NOW],
      ["idle", 900],
    ],
  );
});

test("promotes a thread whose parent is absent to a session", () => {
  const tree = buildTree(
    [thread("orphan", { parentThreadId: "archived-parent" })],
    projects,
    NOW,
    NO_STASH,
    NO_UNREAD,
  );
  assert.deepEqual(ids(tree)[0]!.sessions, [["orphan", []]]);
});

test("names each machine the project's threads run on, and orders projects by activity", () => {
  const tree = buildTree(
    [
      thread("a", { latestAttentionAt: 1 }),
      thread("b", {
        parentThreadId: "a",
        host: { id: "h2", name: "devbox" },
      }),
      thread("c", { host: null }),
      thread("d", { projectId: "p2", latestAttentionAt: 50 }),
    ],
    projects,
    NOW,
    NO_STASH,
    NO_UNREAD,
  );
  assert.deepEqual(
    tree.map((group) => [group.project.id, group.machines]),
    [
      ["p2", ["laptop"]],
      ["p1", ["devbox", "laptop"]],
    ],
  );
});

const stashed = (tree: ReturnType<typeof buildTree<TreeThread, TreeProject>>) =>
  tree.map((group) => ({
    project: group.project.id,
    stashed: group.stashed.map((session) => [
      session.thread.id,
      session.subagents.map((sub) => sub.thread.id),
    ]),
  }));

test("moves stashed sessions and their subagents out of the list, last stashed first", () => {
  const tree = buildTree(
    [
      thread("kept", { latestAttentionAt: 10 }),
      thread("early", { latestAttentionAt: 900 }),
      thread("early-child", { parentThreadId: "early" }),
      thread("late", { latestAttentionAt: 5 }),
    ],
    projects,
    NOW,
    new Map([
      ["early", 100],
      ["late", 200],
    ]),
    NO_UNREAD,
  );
  assert.deepEqual(ids(tree), [{ project: "p1", sessions: [["kept", []]] }]);
  assert.deepEqual(stashed(tree), [
    {
      project: "p1",
      stashed: [
        ["late", []],
        ["early", ["early-child"]],
      ],
    },
  ]);
});

test("does not let stashed sessions move a project up, but keeps a project whose sessions are all stashed", () => {
  const tree = buildTree(
    [
      thread("a", { latestAttentionAt: 50 }),
      thread("b", { projectId: "p2", latestAttentionAt: 900 }),
    ],
    projects,
    NOW,
    new Map([["b", 1000]]),
    NO_UNREAD,
  );
  assert.deepEqual(
    tree.map((group) => [
      group.project.id,
      group.sessions.length,
      group.stashed.length,
    ]),
    [
      ["p1", 1, 0],
      ["p2", 0, 1],
    ],
  );
});

test("leaves a session and its subagents out until its stash has been read", () => {
  const tree = buildTree(
    [
      thread("known", { latestAttentionAt: 10 }),
      thread("known-child", { parentThreadId: "known" }),
      thread("unread", { latestAttentionAt: 900 }),
      thread("unread-child", { parentThreadId: "unread" }),
      thread("elsewhere", { projectId: "p2", latestAttentionAt: 900 }),
    ],
    projects,
    NOW,
    NO_STASH,
    new Set(["unread", "elsewhere", "known-child"]),
  );
  assert.deepEqual(ids(tree), [
    { project: "p1", sessions: [["known", ["known-child"]]] },
  ]);
  assert.equal(tree[0]!.stashed.length, 0);
});

test("brings a stashed session back when any of its threads starts needing you after the stash", () => {
  const needsYou: [string, Partial<TreeThread>][] = [
    ["question", { hasPendingInteraction: true }],
    ["input", { indicator: "waiting-for-input" }],
    ["error", { status: "error" }],
    ["unread-error", { indicator: "unread-error" }],
    ["send-failed", { indicator: "queued-failed" }],
  ];
  for (const [name, state] of needsYou) {
    const tree = buildTree(
      [
        thread("s"),
        thread("child", { parentThreadId: "s", latestAttentionAt: 300, ...state }),
      ],
      projects,
      NOW,
      new Map([["s", 200]]),
      NO_UNREAD,
    );
    assert.deepEqual(ids(tree)[0]!.sessions, [["s", ["child"]]], name);
    assert.equal(tree[0]!.sessions[0]!.stashedAt, 200, name);
  }
});

test("keeps a session stashed through ordinary activity and through needs that predate the stash", () => {
  const tree = buildTree(
    [
      thread("worked", { status: "active", runtimeStatus: "active" }),
      thread("finished", { latestAttentionAt: 300, indicator: "unread-success" }),
      thread("old-error", { status: "error", latestAttentionAt: 100 }),
    ],
    projects,
    NOW,
    new Map([
      ["worked", 200],
      ["finished", 200],
      ["old-error", 200],
    ]),
    NO_UNREAD,
  );
  assert.deepEqual(ids(tree)[0]!.sessions, []);
  assert.equal(tree[0]!.stashed.length, 3);
});

test("counts a session inactive only when none of its threads runs, waits on you, or has background work", () => {
  const session = (sub: Partial<TreeThread>) =>
    buildTree(
      [thread("s"), thread("child", { parentThreadId: "s", ...sub })],
      projects,
      NOW,
      NO_STASH,
      NO_UNREAD,
    )[0]!.sessions[0]!;
  assert.equal(isInactive(session({})), true);
  assert.equal(isInactive(session({ status: "error" })), true);
  for (const runtimeStatus of [
    "starting",
    "active",
    "stopping",
    "provisioning",
    "waiting-for-host",
  ]) {
    assert.equal(isInactive(session({ runtimeStatus })), false, runtimeStatus);
  }
  assert.equal(isInactive(session({ hasPendingInteraction: true })), false);
  assert.equal(isInactive(session({ indicator: "waiting-for-input" })), false);
  for (const work of ["workflows", "backgroundAgents", "backgroundCommands"]) {
    assert.equal(
      isInactive(
        session({
          activity: {
            workflows: 0,
            backgroundAgents: 0,
            backgroundCommands: 0,
            [work]: 1,
          },
        }),
      ),
      false,
      work,
    );
  }
});
