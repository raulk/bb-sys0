// What a row's tooltip says about its agent: model, effort, fast mode,
// provider API, context fill. Pure so it runs under `node --test`; app.tsx
// feeds it the thread's resolved execution options, the provider's model
// catalog entry and the thread's context usage.

/** The fields of `sdk.threads.defaultExecutionOptions` the description reads. */
export interface AgentExecution {
  model: string;
  reasoningLevel: string;
  /** A tier id the provider declares; "fast" is fast mode. */
  serviceTier: string;
}

/** The fields of a provider model catalog entry the description reads. */
export interface AgentModel {
  displayName: string;
  /**
   * The upstream API a multi-route provider (Pi) sends the model to, e.g.
   * "baseten". Absent for single-API providers such as Claude Code and Codex.
   */
  routeProviderId?: string;
}

/** The agent's tooltip fields. */
export interface AgentDescription {
  /** The catalog's model name, else the raw model id: what bb knows. */
  model: string;
  /** Null when the thread has no effort level. */
  effort: string | null;
  /** The "fast" service tier. */
  fast: boolean;
  /** The provider API a multi-route provider sends the model to. */
  route: string | null;
}

/**
 * A model no catalog lists (retired, or the catalog has not loaded) keeps its
 * raw id, with the route read from it when it is routed.
 */
export function describeAgent(
  execution: AgentExecution,
  model: AgentModel | undefined,
): AgentDescription {
  return {
    model: model?.displayName ?? execution.model,
    effort: execution.reasoningLevel || null,
    fast: execution.serviceTier === "fast",
    route: model?.routeProviderId ?? routeOf(execution.model),
  };
}

/**
 * The route of a routed model id ("openai-codex/gpt-6.1-sol"): Pi's ids are
 * `<route>/<model>`, and every catalog entry's id starts with its
 * `routeProviderId`. Null for an unrouted id.
 */
function routeOf(id: string): string | null {
  const slash = id.indexOf("/");
  return slash < 0 ? null : id.slice(0, slash);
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
  /**
   * Past half the window the fill is drawn on the row, where it warns of
   * auto-compaction; below that only the tooltip names it.
   */
  onRow: boolean;
  /** "71%", or "about 71%" when bb counted the tokens itself. */
  percent: string;
  /** "142k of 200k tokens". */
  tokens: string;
}

/** Null when the window is unknown (reported as 0), so no fill can be drawn. */
export function describeContext(
  usage: AgentContextUsage,
): ContextDescription | null {
  if (usage.modelContextWindow <= 0) return null;
  const fill = Math.min(1, usage.usedTokens / usage.modelContextWindow);
  return {
    fill,
    onRow: fill > 0.5,
    percent: `${usage.estimated ? "about " : ""}${Math.round(fill * 100)}%`,
    tokens: `${formatTokens(usage.usedTokens)} of ${formatTokens(usage.modelContextWindow)} tokens`,
  };
}

/** "950", "142k", "1.2M", "1M". */
function formatTokens(tokens: number): string {
  if (tokens < 1000) return String(tokens);
  if (tokens < 1_000_000) return `${Math.round(tokens / 1000)}k`;
  return `${Number((tokens / 1_000_000).toFixed(1))}M`;
}
