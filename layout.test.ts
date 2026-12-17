import { test } from "node:test";
import assert from "node:assert/strict";
import {
  EMPTY_LAYOUT,
  applyOp,
  parseLayout,
  placeLayout,
  threadKey,
  wsKey,
  type LayoutDoc,
} from "./layout.ts";
import type { TreeBlocks, TreeNode } from "./tree.ts";

type T = { id: string; projectId: string };
type P = { id: string; name: string; isPersonal: boolean };

const ael: P = { id: "p_ael", name: "ael", isPersonal: false };
const spinal: P = { id: "p_spinal", name: "spinal", isPersonal: false };
const node = (id: string, projectId = ael.id): TreeNode<T> => ({
  thread: { id, projectId },
  activityAt: 0,
  latestAt: 0,
  children: [],
  detached: false,
});
const tree = (active: TreeNode<T>[], all: TreeNode<T>[] = []): TreeBlocks<T, P> => {
  const group = (list: TreeNode<T>[]) =>
    [ael, spinal].flatMap((project) => {
      const sessions = list.filter((s) => s.thread.projectId === project.id);
      return sessions.length ? [{ project, machines: [], sessions }] : [];
    });
  return { active: group(active), all: group(all) };
};
const ids = (list: TreeNode<T>[]) => list.map((s) => s.thread.id);
const run = (...ops: Parameters<typeof applyOp>[1][]) =>
  ops.reduce<LayoutDoc>((doc, op) => applyOp(doc, op), EMPTY_LAYOUT);

test("creating a workstream with sessions moves them out of the loose list", () => {
  const doc = run({ op: "createWorkstream", id: "w1", projectId: ael.id, name: " Release ", threadIds: ["a", "b"] });
  assert.equal(doc.workstreams[0]!.name, "Release");
  const placed = placeLayout(tree([node("a"), node("b"), node("c")]), [ael, spinal], doc);
  assert.deepEqual(ids(placed.active[0]!.sessions), ["c"]);
  assert.deepEqual(ids(placed.active[0]!.workstreams[0]!.sessions), ["b", "a"]);
});

test("a blank name creates nothing", () => {
  assert.equal(run({ op: "createWorkstream", id: "w1", projectId: ael.id, name: "  " }), EMPTY_LAYOUT);
});

test("assign places a session above another, and reorders within the workstream", () => {
  let doc = run(
    { op: "createWorkstream", id: "w1", projectId: ael.id, name: "W", threadIds: ["a", "b", "c"] },
  );
  assert.deepEqual(doc.order.w1, ["c", "b", "a"]);
  doc = applyOp(doc, { op: "assign", threadId: "a", workstreamId: "w1", before: "c" });
  assert.deepEqual(doc.order.w1, ["a", "c", "b"]);
  doc = applyOp(doc, { op: "assign", threadId: "a", workstreamId: "w1", before: null });
  assert.deepEqual(doc.order.w1, ["c", "b", "a"]);
});

test("moving a session to another workstream or out of any keeps both orders right", () => {
  let doc = run(
    { op: "createWorkstream", id: "w1", projectId: ael.id, name: "One", threadIds: ["a"] },
    { op: "createWorkstream", id: "w2", projectId: ael.id, name: "Two" },
  );
  doc = applyOp(doc, { op: "assign", threadId: "a", workstreamId: "w2" });
  assert.deepEqual(doc.order.w1, []);
  assert.deepEqual(doc.order.w2, ["a"]);
  doc = applyOp(doc, { op: "assign", threadId: "a", workstreamId: null });
  assert.equal(doc.members.a, undefined);
  assert.deepEqual(doc.order.w2, []);
});

test("a session only joins a workstream of its own project", () => {
  const doc = run({ op: "createWorkstream", id: "w1", projectId: ael.id, name: "W", threadIds: ["s"] });
  const placed = placeLayout(tree([node("s", spinal.id)]), [ael, spinal], doc);
  const spinalGroup = placed.active.find((g) => g.project.id === spinal.id)!;
  assert.deepEqual(ids(spinalGroup.sessions), ["s"]);
});

test("Focus takes sessions and workstreams out of Active and All, in the user's order", () => {
  const doc = run(
    { op: "createWorkstream", id: "w1", projectId: ael.id, name: "W", threadIds: ["a"] },
    { op: "focusAdd", key: threadKey("old") },
    { op: "focusAdd", key: wsKey("w1"), before: threadKey("old") },
  );
  const placed = placeLayout(tree([node("a"), node("b")], [node("old")]), [ael, spinal], doc);
  assert.deepEqual(placed.focus.map((f) => f.key), ["ws:w1", "t:old"]);
  assert.deepEqual(ids(placed.active[0]!.sessions), ["b"]);
  assert.equal(placed.active[0]!.workstreams.length, 0);
  assert.equal(placed.all.length, 0);
});

test("a focused session inside an unfocused workstream shows once, in Focus", () => {
  const doc = run(
    { op: "createWorkstream", id: "w1", projectId: ael.id, name: "W", threadIds: ["a", "b"] },
    { op: "focusAdd", key: threadKey("a") },
  );
  // assign took "a" out of Focus as a loose session; add it back explicitly.
  const placed = placeLayout(tree([node("a"), node("b")]), [ael, spinal], doc);
  const shown = [
    ...placed.focus.flatMap((f) => (f.kind === "session" ? [f.session.thread.id] : ids(f.group.sessions))),
    ...placed.active.flatMap((g) => [...ids(g.sessions), ...g.workstreams.flatMap((w) => ids(w.sessions))]),
  ];
  assert.deepEqual(shown.sort(), ["a", "b"]);
});

test("a workstream sits in Active when any session is active, else in All", () => {
  const doc = run(
    { op: "createWorkstream", id: "w1", projectId: ael.id, name: "W", threadIds: ["new", "old"] },
    { op: "createWorkstream", id: "w2", projectId: ael.id, name: "Quiet", threadIds: ["older"] },
  );
  const placed = placeLayout(tree([node("new")], [node("old"), node("older")]), [ael, spinal], doc);
  assert.deepEqual(placed.active[0]!.workstreams.map((w) => w.workstream.id), ["w1"]);
  assert.deepEqual(ids(placed.active[0]!.workstreams[0]!.sessions), ["new", "old"].sort((a, b) => doc.order.w1!.indexOf(a) - doc.order.w1!.indexOf(b)));
  assert.deepEqual(placed.all[0]!.workstreams.map((w) => w.workstream.id), ["w2"]);
});

test("an empty workstream still shows under Active, even in a project with no sessions there", () => {
  const doc = run({ op: "createWorkstream", id: "w1", projectId: spinal.id, name: "Empty" });
  const placed = placeLayout(tree([node("a")]), [ael, spinal], doc);
  assert.deepEqual(placed.active.map((g) => g.project.id), [ael.id, spinal.id]);
  assert.equal(placed.active[1]!.workstreams[0]!.sessions.length, 0);
});

test("archiving hides a workstream; its membership stays for unarchived sessions", () => {
  let doc = run(
    { op: "createWorkstream", id: "w1", projectId: ael.id, name: "W", threadIds: ["a"] },
    { op: "focusAdd", key: wsKey("w1") },
  );
  doc = applyOp(doc, { op: "archiveWorkstream", id: "w1", at: 5 });
  assert.equal(doc.focus.length, 0);
  assert.equal(doc.members.a, "w1");
  const placed = placeLayout(tree([node("a")]), [ael, spinal], doc);
  // An unarchived session whose workstream is archived is loose again.
  assert.deepEqual(ids(placed.active[0]!.sessions), ["a"]);
  assert.equal(placed.active[0]!.workstreams.length, 0);
});

test("deleting a workstream ungroups its sessions and drops it from Focus", () => {
  const doc = run(
    { op: "createWorkstream", id: "w1", projectId: ael.id, name: "W", threadIds: ["a"] },
    { op: "focusAdd", key: wsKey("w1") },
    { op: "deleteWorkstream", id: "w1" },
  );
  assert.deepEqual(doc, { ...EMPTY_LAYOUT, order: {} });
});

test("workstreams reorder within the document", () => {
  let doc = run(
    { op: "createWorkstream", id: "w1", projectId: ael.id, name: "One" },
    { op: "createWorkstream", id: "w2", projectId: ael.id, name: "Two" },
  );
  doc = applyOp(doc, { op: "moveWorkstream", id: "w2", before: "w1" });
  assert.deepEqual(doc.workstreams.map((w) => w.id), ["w2", "w1"]);
  assert.equal(applyOp(doc, { op: "moveWorkstream", id: "w2", before: "w1" }), doc);
});

test("unknown ids are ignored, not pruned", () => {
  const doc = run(
    { op: "createWorkstream", id: "w1", projectId: ael.id, name: "W", threadIds: ["gone"] },
    { op: "focusAdd", key: threadKey("also-gone") },
  );
  const placed = placeLayout(tree([node("a")]), [ael, spinal], doc);
  assert.deepEqual(placed.focus, []);
  assert.equal(doc.members.gone, "w1");
  assert.deepEqual(doc.focus, ["t:also-gone"]);
});

test("parseLayout drops malformed parts and keeps the rest", () => {
  const doc = parseLayout({
    workstreams: [{ id: "w1", projectId: "p", name: "W" }, { id: 3 }],
    members: { a: "w1", b: 7 },
    focus: ["ws:w1", "junk", 4],
    order: { w1: ["a", 2] },
  });
  assert.deepEqual(doc, {
    version: 1,
    workstreams: [{ id: "w1", projectId: "p", name: "W", archivedAt: null }],
    members: { a: "w1" },
    focus: ["ws:w1"],
    order: { w1: ["a"] },
  });
  assert.equal(parseLayout(null), EMPTY_LAYOUT);
});
