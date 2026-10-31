import assert from "node:assert/strict";
import { test } from "node:test";
import { describeAgent, describeContext } from "./agent-meta.ts";

test("names the catalog model with its effort, fast mode and route", () => {
  assert.deepEqual(
    describeAgent(
      {
        model: "baseten/deepseek-v4.1-flash",
        reasoningLevel: "high",
        serviceTier: "fast",
      },
      { displayName: "DeepSeek V4.1 Flash", routeProviderId: "baseten" },
    ),
    {
      model: "DeepSeek V4.1 Flash",
      effort: "high",
      fast: true,
      route: "baseten",
    },
  );
});

test("falls back to an unrouted model id and leaves out the default tier", () => {
  assert.deepEqual(
    describeAgent(
      {
        model: "claude-opus-5-5",
        reasoningLevel: "medium",
        serviceTier: "default",
      },
      undefined,
    ),
    { model: "claude-opus-5-5", effort: "medium", fast: false, route: null },
  );
});

test("leaves out an empty effort", () => {
  assert.equal(
    describeAgent(
      { model: "m", reasoningLevel: "", serviceTier: "default" },
      { displayName: "GLM 5.3 Flash" },
    ).effort,
    null,
  );
});

test("reads the route from a routed id no catalog lists, keeping the raw id as its name", () => {
  const { model, route } = describeAgent(
    {
      model: "openai-codex/gpt-6.1-sol",
      reasoningLevel: "xhigh",
      serviceTier: "fast",
    },
    undefined,
  );
  assert.deepEqual(
    [model, route],
    ["openai-codex/gpt-6.1-sol", "openai-codex"],
  );
});

test("describes context fill as a fraction of the model's window", () => {
  assert.deepEqual(
    describeContext({
      usedTokens: 142_300,
      modelContextWindow: 200_000,
      estimated: false,
    }),
    {
      fill: 0.7115,
      onRow: true,
      percent: "71%",
      tokens: "142k of 200k tokens",
    },
  );
  assert.deepEqual(
    describeContext({
      usedTokens: 1_200_000,
      modelContextWindow: 1_000_000,
      estimated: true,
    }),
    {
      fill: 1,
      onRow: true,
      percent: "about 100%",
      tokens: "1.2M of 1M tokens",
    },
  );
});

test("keeps context at or under half the window off the row", () => {
  assert.equal(
    describeContext({
      usedTokens: 100_000,
      modelContextWindow: 200_000,
      estimated: false,
    })?.onRow,
    false,
  );
  assert.equal(
    describeContext({
      usedTokens: 100_001,
      modelContextWindow: 200_000,
      estimated: false,
    })?.onRow,
    true,
  );
});

test("has no context fill without a known window", () => {
  assert.equal(
    describeContext({ usedTokens: 5, modelContextWindow: 0, estimated: false }),
    null,
  );
});
