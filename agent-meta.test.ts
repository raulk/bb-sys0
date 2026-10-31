import assert from "node:assert/strict";
import { test } from "node:test";
import {
  abbreviateEffort,
  abbreviateModel,
  describeAgent,
  describeContext,
} from "./agent-meta.ts";

test("labels the short model with its effort, and keeps fast mode and route apart", () => {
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
      label: "DS V4.1 Flash (high)",
      fast: true,
      route: "baseten",
      title: "Model: DeepSeek V4.1 Flash\nEffort: high\nFast mode\nAPI: baseten",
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
    {
      label: "claude-opus-5-5 (med)",
      fast: false,
      route: null,
      title: "Model: claude-opus-5-5\nEffort: medium",
    },
  );
});

test("leaves out an empty effort", () => {
  assert.deepEqual(
    describeAgent(
      { model: "m", reasoningLevel: "", serviceTier: "default" },
      { displayName: "GLM 5.3 Flash" },
    ).label,
    "GLM 5.3 Flash",
  );
});

test("reads the name and route from a routed id no catalog lists", () => {
  const { label, route } = describeAgent(
    {
      model: "openai-codex/gpt-6.1-sol",
      reasoningLevel: "xhigh",
      serviceTier: "fast",
    },
    undefined,
  );
  assert.deepEqual([label, route], ["Sol 6.1 (xhigh)", "openai-codex"]);
});

test("shortens model names by dropping the vendor and putting the name first", () => {
  const cases: [string, string][] = [
    ["Opus 5.5", "Opus 5.5"],
    ["Sonnet 5.5", "Sonnet 5.5"],
    ["GPT-6-Astra", "Astra 6"],
    ["GPT-6.1-Sol", "Sol 6.1"],
    ["GPT-6.1 Terra", "Terra 6.1"],
    ["DeepSeek V4.1 Flash", "DS V4.1 Flash"],
    ["GLM 5.3 Flash", "GLM 5.3 Flash"],
    ["Kimi K2.7 Code", "Kimi K2.7 Code"],
    ["Gpt-5.5", "Gpt 5.5"],
  ];
  for (const [name, short] of cases)
    assert.equal(abbreviateModel(name), short, name);
});

test("shortens only medium effort", () => {
  assert.deepEqual(
    ["low", "medium", "high", "xhigh", "max"].map(abbreviateEffort),
    ["low", "med", "high", "xhigh", "max"],
  );
});

test("describes context fill as a fraction of the model's window", () => {
  assert.deepEqual(
    describeContext({
      usedTokens: 142_300,
      modelContextWindow: 200_000,
      estimated: false,
    }),
    { fill: 0.7115, title: "Context: 71% (142k of 200k tokens)" },
  );
  assert.deepEqual(
    describeContext({
      usedTokens: 1_200_000,
      modelContextWindow: 1_000_000,
      estimated: true,
    }),
    { fill: 1, title: "Context: about 100% (1.2M of 1M tokens)" },
  );
});

test("has no context fill without a known window", () => {
  assert.equal(
    describeContext({ usedTokens: 5, modelContextWindow: 0, estimated: false }),
    null,
  );
});
