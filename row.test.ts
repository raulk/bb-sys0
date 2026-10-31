import assert from "node:assert/strict";
import { test } from "node:test";
import { statusGlyph, type RowThread } from "./row.ts";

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
