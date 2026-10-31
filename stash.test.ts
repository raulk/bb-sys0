import assert from "node:assert/strict";
import { test } from "node:test";
import { StashWrites } from "./stash.ts";

test("a rejected write shows the value from before it", () => {
  const writes = new StashWrites();
  const write = writes.begin("s", null, 100);
  assert.equal(writes.settle("s", write, false), null);
});

test("an accepted write keeps its value", () => {
  const writes = new StashWrites();
  const write = writes.begin("s", null, 100);
  assert.equal(writes.settle("s", write, true), 100);
});

test("two rejected writes fall back to the value before both, in either order", () => {
  for (const order of [
    [0, 1],
    [1, 0],
  ]) {
    const writes = new StashWrites();
    const sent = [writes.begin("s", 50, null), writes.begin("s", null, 100)];
    // While one write is in flight, the newest write still in flight shows.
    assert.equal(writes.settle("s", sent[order[0]!]!, false), order[0] === 0 ? 100 : null);
    assert.equal(writes.settle("s", sent[order[1]!]!, false), 50);
  }
});

test("a rejected write after an accepted one falls back to the accepted value", () => {
  const writes = new StashWrites();
  const stash = writes.begin("s", null, 100);
  const undo = writes.begin("s", 100, null);
  assert.equal(writes.settle("s", stash, true), null);
  assert.equal(writes.settle("s", undo, false), 100);
});

test("an accepted write that settles after a later rejected one still shows", () => {
  const writes = new StashWrites();
  const stash = writes.begin("s", null, 100);
  const undo = writes.begin("s", 100, null);
  assert.equal(writes.settle("s", undo, false), 100);
  assert.equal(writes.settle("s", stash, true), 100);
});

test("starts from the shown value again once every write has settled", () => {
  const writes = new StashWrites();
  writes.settle("s", writes.begin("s", null, 100), true);
  assert.equal(writes.settle("s", writes.begin("s", 100, null), false), 100);
});

test("keeps threads apart", () => {
  const writes = new StashWrites();
  const a = writes.begin("a", null, 100);
  writes.begin("b", null, 200);
  assert.equal(writes.settle("a", a, false), null);
});
