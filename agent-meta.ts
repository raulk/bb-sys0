// The muted line under each agent: model, effort, fast mode, provider API.
// Pure so it runs under `node --test`; app.tsx feeds it the thread's resolved
// execution options and the provider's model catalog entry.

/** The fields of `sdk.threads.defaultExecutionOptions` the line reads. */
export interface AgentExecution {
  model: string;
  reasoningLevel: string;
  /** A tier id the provider declares; "fast" is fast mode. */
  serviceTier: string;
}

/** The fields of a provider model catalog entry the line reads. */
export interface AgentModel {
  displayName: string;
  /**
   * The upstream API a multi-route provider (Pi) sends the model to, e.g.
   * "baseten". Absent for single-API providers such as Claude Code and Codex.
   */
  routeProviderId?: string;
}

/** What the muted text beside the time shows, plus its full-name tooltip. */
export interface AgentDescription {
  /** Short model name with its effort: "Sol 6.1 (xhigh)". */
  label: string;
  /** Fast service tier; drawn as an icon, not text. */
  fast: boolean;
  /** The provider API a multi-route provider sends the model to. */
  route: string | null;
  /** Full names for the tooltip, one labelled line each: "Model: GPT-6.1 Sol\nEffort: xhigh". */
  title: string;
}

/**
 * A model no catalog lists (retired, or the catalog has not loaded) is named
 * from its routed id when it has one, else shown as its raw id; the default
 * tier is left out.
 */
export function describeAgent(
  execution: AgentExecution,
  model: AgentModel | undefined,
): AgentDescription {
  const shown = model ?? modelFromRoutedId(execution.model);
  const name = shown ? abbreviateModel(shown.displayName) : execution.model;
  const effort = execution.reasoningLevel;
  const fast = execution.serviceTier === "fast";
  const route = shown?.routeProviderId ?? null;
  return {
    label: effort ? `${name} (${abbreviateEffort(effort)})` : name,
    fast,
    route,
    // The tooltip names what bb knows: the catalog's name, else the raw id.
    title: [
      `Model: ${model?.displayName ?? execution.model}`,
      effort ? `Effort: ${effort}` : "",
      fast ? "Fast mode" : "",
      route ? `API: ${route}` : "",
    ]
      .filter((line) => line !== "")
      .join("\n"),
  };
}

/**
 * A name and route read from a routed model id ("openai-codex/gpt-6.1-sol"),
 * for a model no catalog lists: Pi's ids are `<route>/<model>`, and every
 * catalog entry's id starts with its `routeProviderId`. Undefined for an
 * unrouted id.
 */
function modelFromRoutedId(id: string): AgentModel | undefined {
  const slash = id.indexOf("/");
  if (slash < 0) return undefined;
  const name = id.slice(id.lastIndexOf("/") + 1);
  return {
    displayName: name.replace(
      /(^|-)([a-z])/g,
      (_, sep: string, c: string) => sep + c.toUpperCase(),
    ),
    routeProviderId: id.slice(0, slash),
  };
}

// Vendor words the provider icon beside the line already shows.
const VENDOR_WORDS = new Set(["claude", "gpt", "openai", "anthropic"]);

// Long family names with a short form people already use.
const NAME_ABBREVIATIONS: Record<string, string> = { DeepSeek: "DS" };

/**
 * Drops the vendor word and puts the model's name before its version:
 * "GPT-6.1-Sol" → "Sol 6.1", "DeepSeek V4.1 Flash" → "DS V4.1 Flash".
 * Names that already lead with their name ("Opus 5.5") are unchanged.
 */
export function abbreviateModel(displayName: string): string {
  const all = displayName.split(/[\s-]+/).filter((word) => word !== "");
  const named = all.filter((word) => !VENDOR_WORDS.has(word.toLowerCase()));
  // Keep the vendor when it is the only name ("GPT 5.5").
  const words = (named.some((word) => !/^\d/.test(word)) ? named : all).map(
    (word) => NAME_ABBREVIATIONS[word] ?? word,
  );
  const version = words.findIndex((word) => /^\d/.test(word));
  return (version === 0 ? [...words.slice(1), words[0]!] : words).join(" ");
}

/** "medium" → "med"; every other level is already short enough. */
export function abbreviateEffort(level: string): string {
  return level === "medium" ? "med" : level;
}

/** The fields of a thread's context usage the fill reads. */
export interface AgentContextUsage {
  usedTokens: number;
  modelContextWindow: number;
  /** bb counted the tokens itself rather than reading them from the provider. */
  estimated: boolean;
}

export interface ContextDescription {
  /** Used share of the model's window, clamped to 0..1. */
  fill: number;
  title: string;
}

/** Null when the window is unknown (reported as 0), so no fill can be drawn. */
export function describeContext(
  usage: AgentContextUsage,
): ContextDescription | null {
  if (usage.modelContextWindow <= 0) return null;
  const fill = Math.min(1, usage.usedTokens / usage.modelContextWindow);
  const percent = `${usage.estimated ? "about " : ""}${Math.round(fill * 100)}%`;
  return {
    fill,
    title: `Context: ${percent} (${formatTokens(usage.usedTokens)} of ${formatTokens(usage.modelContextWindow)} tokens)`,
  };
}

/** "950", "142k", "1.2M", "1M". */
function formatTokens(tokens: number): string {
  if (tokens < 1000) return String(tokens);
  if (tokens < 1_000_000) return `${Math.round(tokens / 1000)}k`;
  return `${Number((tokens / 1_000_000).toFixed(1))}M`;
}
