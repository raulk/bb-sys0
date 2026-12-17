import assert from "node:assert/strict";
import { test } from "node:test";
import { railState, rollupGlyph, statusGlyph, type RowThread } from "./row.ts";
import type { TreeNode, TreeThread } from "./tree.ts";

function thread(overrides: Partial<RowThread> = {}): RowThread {
  return {
    status: "idle",
    runtimeStatus: "idle",
    hasPendingInteraction: false,
    indicator: "none",
    isUnread: false,
    ...overrides,
  };
}

test("shows the pencil for an idle thread with an unsent draft", () => {
  assert.equal(statusGlyph(thread(), true), "draft");
  assert.equal(statusGlyph(thread({ isUnread: true }), true), "draft");
});

test("keeps states that need you or show work ahead of the draft", () => {
  assert.equal(statusGlyph(thread({ hasPendingInteraction: true }), true), "waiting");
  assert.equal(statusGlyph(thread({ indicator: "waiting-for-input" }), true), "waiting");
  assert.equal(statusGlyph(thread({ runtimeStatus: "active" }), true), "running");
  assert.equal(statusGlyph(thread({ status: "error" }), true), "error");
  assert.equal(statusGlyph(thread({ indicator: "queued-failed" }), true), "error");
});

test("falls back to unread, then idle, without a draft", () => {
  assert.equal(statusGlyph(thread({ isUnread: true }), false), "unread");
  assert.equal(statusGlyph(thread(), false), "idle");
  assert.equal(statusGlyph(thread({ runtimeStatus: "provisioning" }), false), "running");
});

test("rolls up the most urgent status, ignoring drafts", () => {
  assert.equal(rollupGlyph([thread(), thread({ isUnread: true })]), "unread");
  assert.equal(
    rollupGlyph([thread({ runtimeStatus: "active" }), thread({ status: "error" })]),
    "error",
  );
  assert.equal(
    rollupGlyph([thread({ status: "error" }), thread({ hasPendingInteraction: true })]),
    "waiting",
  );
  assert.equal(rollupGlyph([thread()]), "idle");
  assert.equal(rollupGlyph([]), "idle");
});

type RailThread = TreeThread & RowThread;
function railThread(id: string, overrides: Partial<RailThread> = {}): RailThread {
  return {
    id,
    projectId: "p",
    parentThreadId: null,
    status: "idle",
    runtimeStatus: "idle",
    hasPendingInteraction: false,
    indicator: "none",
    activity: { workflows: 0, backgroundAgents: 0, backgroundCommands: 0 },
    latestAttentionAt: 0,
    createdAt: 0,
    isHidden: false,
    isUnread: false,
    originKind: null,
    isPinned: false,
    pinnedAt: null,
    pinSortKey: null,
    host: null,
    ...overrides,
  };
}
const node = (
  thread: RailThread,
  children: TreeNode<RailThread>[] = [],
): TreeNode<RailThread> => ({
  thread,
  activityAt: 0,
  latestAt: 0,
  children,
  detached: false,
});

test("rail: own work is running, sub-agent work is delegating", () => {
  const worker = node(railThread("w", { runtimeStatus: "active" }));
  assert.equal(railState(node(railThread("s"), [worker])), "delegating");
  assert.equal(
    railState(node(railThread("s", { runtimeStatus: "active" }), [worker])),
    "running",
  );
  assert.equal(
    railState(
      node(
        railThread("s", {
          activity: { workflows: 0, backgroundAgents: 2, backgroundCommands: 0 },
        }),
      ),
    ),
    "delegating",
  );
});

test("rail: work outranks an old failure below it", () => {
  const failed = node(railThread("e", { status: "error" }));
  assert.equal(
    railState(node(railThread("s", { runtimeStatus: "active" }), [failed])),
    "running",
  );
  const worker = node(railThread("w", { runtimeStatus: "active" }));
  assert.equal(railState(node(railThread("s"), [failed, worker])), "delegating");
});

test("rail: waiting anywhere outranks work; failures outrank unread", () => {
  const waiting = node(railThread("q", { hasPendingInteraction: true }));
  assert.equal(
    railState(node(railThread("s", { runtimeStatus: "active" }), [waiting])),
    "waiting",
  );
  assert.equal(
    railState(node(railThread("s"), [node(railThread("e", { status: "error" }))])),
    "error",
  );
  assert.equal(
    railState(node(railThread("s"), [node(railThread("u", { isUnread: true }))])),
    "unread",
  );
  assert.equal(railState(node(railThread("s"))), "idle");
});
