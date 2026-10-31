// sys0 — the agent tree, in the thread side panel.
//
// Prototype of a sidebar replacement: one section per project, sessions
// sorted by activity, subagents one level down. It lives in a fixed side
// panel tab so bb's own sidebar stays in place while we iterate.
import { useEffect, useMemo, useRef, useState } from "react";
import type { MouseEvent } from "react";
import {
  definePluginApp,
  experimental_ProviderIcon as ProviderIcon,
  experimental_useProviders,
  experimental_useSidebarThreads,
  experimental_useThreadActions,
  ThreadTitle,
  useBbNavigate,
  useSdk,
  type PluginProvidersState,
  type PluginSidebarThread,
} from "@get-bb/plugin-sdk/app";
import { Pulse, Ring } from "loading-dev";
import { Icon } from "@/components/ui/icon";
import { cn } from "@/lib/utils";
import {
  describeAgent,
  describeContext,
  type AgentDescription,
  type AgentModel,
  type ContextDescription,
} from "./agent-meta";
import {
  buildTree,
  formatAge,
  isInactive,
  RUNNING_STATUSES,
  type TreeAgent,
  type TreeSession,
} from "./tree";

/** Wall clock that ticks often enough for minute-granular ages. */
function useNow(intervalMs = 30_000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(id);
  }, [intervalMs]);
  return now;
}

type Provider = PluginProvidersState["providers"][number];

type Sdk = ReturnType<typeof useSdk>;

/**
 * One value per visible thread, keyed by thread id, loaded with `load`.
 * Refetched when the thread's `updatedAt` or status moves (a turn ending
 * changes both execution options and context); a failed or empty load leaves
 * the thread out. `load` must be stable (module-level).
 */
function useThreadValues<R>(
  threads: readonly PluginSidebarThread[],
  load: (sdk: Sdk, threadId: string) => Promise<R | null | undefined>,
): ReadonlyMap<string, R> {
  const sdk = useSdk();
  const [values, setValues] = useState<ReadonlyMap<string, R>>(
    () => new Map(),
  );
  // The version last requested per thread, so a render never refetches.
  const requested = useRef(new Map<string, string>());
  useEffect(() => {
    for (const thread of threads) {
      const version = `${thread.updatedAt}/${thread.status}`;
      if (thread.isHidden || requested.current.get(thread.id) === version) {
        continue;
      }
      requested.current.set(thread.id, version);
      load(sdk, thread.id).then(
        (value) => {
          if (value != null) {
            setValues((prev) => new Map(prev).set(thread.id, value));
          }
        },
        () => {},
      );
    }
  }, [sdk, threads, load]);
  return values;
}

/** The model, effort and tier the thread's next turn runs with. */
const loadExecution = (sdk: Sdk, threadId: string) =>
  sdk.threads.defaultExecutionOptions({ threadId });

/** The thread's context usage; null before its first reported turn. */
const loadContext = async (sdk: Sdk, threadId: string) =>
  (await sdk.threads.context({ threadId })).usage;

/**
 * Model catalog entries by `catalogKey(thread)/<model>`. Catalogs are
 * host-scoped (Pi's lists the routes configured on that machine), so each
 * provider's catalog is read once per machine its threads run on.
 */
/** One catalog per provider and machine: `<providerId>@<hostId>`. */
const catalogKey = (thread: PluginSidebarThread) =>
  `${thread.providerId}@${thread.host?.id ?? ""}`;

function useModelCatalog(
  threads: readonly PluginSidebarThread[],
): ReadonlyMap<string, AgentModel> {
  const sdk = useSdk();
  const [models, setModels] = useState<ReadonlyMap<string, AgentModel>>(
    () => new Map(),
  );
  const requested = useRef(new Set<string>());
  useEffect(() => {
    for (const thread of threads) {
      const key = catalogKey(thread);
      if (thread.isHidden || requested.current.has(key)) continue;
      requested.current.add(key);
      const providerId = thread.providerId;
      const scope = thread.host ? { hostId: thread.host.id } : {};
      sdk.providers.models({ providerId, ...scope }).then(
        ({ models: entries }) =>
          setModels((prev) => {
            const next = new Map(prev);
            for (const entry of entries) {
              next.set(`${key}/${entry.model}`, entry);
            }
            return next;
          }),
        () => {},
      );
    }
  }, [sdk, threads]);
  return models;
}

/**
 * One glyph for the thread's state, no text: a spinner while it works, a
 * pulse while it waits on the user, a dot for unread or failed work, and a
 * faint dot when idle. The accessible name is bb's own indicator label.
 */
function StatusIndicator({ thread }: { thread: PluginSidebarThread }) {
  return (
    // The spinners draw with role="presentation", so the wrapper carries the name.
    <span
      role="img"
      aria-label={thread.indicatorLabel ?? thread.runtimeStatus}
      className="flex size-4 shrink-0 items-center justify-center"
    >
      {thread.hasPendingInteraction ||
      thread.indicator === "waiting-for-input" ? (
        <Pulse size={14} className="text-amber-500" />
      ) : RUNNING_STATUSES.has(thread.runtimeStatus) ? (
        <Ring size={14} />
      ) : (
        <span
          className={cn(
            "size-1.5 rounded-full",
            thread.status === "error" ||
              thread.indicator === "unread-error" ||
              thread.indicator === "queued-failed"
              ? "bg-destructive"
              : thread.isUnread
                ? "bg-primary"
                : "bg-muted-foreground/30",
          )}
        />
      )}
    </span>
  );
}


// Collapsed node keys ("project:<id>", "session:<id>") persist per browser,
// so every thread's panel and every reload shows the same tree.
const COLLAPSED_STORAGE_KEY = "sys0:collapsed";

function readCollapsed(): Set<string> {
  try {
    const stored: unknown = JSON.parse(
      localStorage.getItem(COLLAPSED_STORAGE_KEY) ?? "[]",
    );
    return new Set(
      Array.isArray(stored)
        ? stored.filter((key): key is string => typeof key === "string")
        : [],
    );
  } catch {
    return new Set();
  }
}

function useCollapsed() {
  const [collapsed, setCollapsed] =
    useState<ReadonlySet<string>>(readCollapsed);
  const toggle = (key: string) =>
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (!next.delete(key)) next.add(key);
      localStorage.setItem(COLLAPSED_STORAGE_KEY, JSON.stringify([...next]));
      return next;
    });
  return { collapsed, toggle };
}

// The stash lives in this plugin's metadata namespace on the session's
// thread, so it follows the thread across browsers and leaves bb's own
// sidebar untouched.
const STASHED_AT = "stashedAt";
// bb's metadata list reads at most this many threads per request.
const METADATA_BATCH = 200;
// How long the Stashed row offers Undo after a stash.
const UNDO_MS = 6_000;

/**
 * Stash times by session thread id, read once per thread from plugin
 * metadata, plus the writes. Writes apply locally first and roll back if bb
 * rejects them. `loaded` turns true once the first non-empty read settles,
 * so stashed sessions never flash in the list; a failed read counts as no
 * stash. Another browser's changes show after a
 * reload.
 */
function useStash(threads: readonly PluginSidebarThread[]) {
  const sdk = useSdk();
  const [stashedAt, setStashedAt] = useState<ReadonlyMap<string, number>>(
    () => new Map(),
  );
  const [loaded, setLoaded] = useState(false);
  const [undoable, setUndoable] = useState<string | null>(null);
  const requested = useRef(new Set<string>());
  useEffect(() => {
    const ids = threads
      .filter((t) => !t.isHidden && !requested.current.has(t.id))
      .map((t) => t.id);
    for (const id of ids) requested.current.add(id);
    const batches: string[][] = [];
    for (let i = 0; i < ids.length; i += METADATA_BATCH) {
      batches.push(ids.slice(i, i + METADATA_BATCH));
    }
    void Promise.allSettled(
      batches.map(async (threadIds) => {
        const { threads: rows } =
          await sdk.threads.experimental_listPluginMetadata({ threadIds });
        const found = rows.flatMap(({ threadId, metadata }) => {
          const at = metadata[STASHED_AT];
          return typeof at === "number" ? [[threadId, at] as const] : [];
        });
        if (found.length > 0) {
          setStashedAt((prev) => new Map([...prev, ...found]));
        }
      }),
    ).then(() => {
      if (ids.length > 0) setLoaded(true);
    });
  }, [sdk, threads]);
  useEffect(() => {
    if (undoable === null) return;
    const id = setTimeout(() => setUndoable(null), UNDO_MS);
    return () => clearTimeout(id);
  }, [undoable]);

  const write = (threadId: string, at: number | null) => {
    const before = stashedAt.get(threadId) ?? null;
    const apply = (value: number | null) =>
      setStashedAt((prev) => {
        const next = new Map(prev);
        if (value === null) next.delete(threadId);
        else next.set(threadId, value);
        return next;
      });
    apply(at);
    sdk.threads
      .updatePluginMetadata(
        at === null
          ? { threadId, remove: [STASHED_AT] }
          : { threadId, set: { [STASHED_AT]: at } },
      )
      .catch(() => apply(before));
  };
  return {
    stashedAt,
    loaded,
    /** The session stashed in the last few seconds, which can be undone. */
    undoable,
    stash: (threadId: string) => {
      write(threadId, Date.now());
      setUndoable(threadId);
    },
    unstash: (threadId: string) => {
      write(threadId, null);
      setUndoable((current) => (current === threadId ? null : current));
    },
  };
}

/**
 * Stash or unstash a session. Only inactive sessions can be stashed; on an
 * active one the button stays (hover-only, like archive) but is disabled
 * and says why.
 */
function StashButton({
  thread,
  stashed,
  canStash,
  onClick,
}: {
  thread: PluginSidebarThread;
  stashed: boolean;
  canStash: boolean;
  onClick: () => void;
}) {
  const label = stashed
    ? "Unstash"
    : canStash
      ? "Stash"
      : "Only inactive sessions can be stashed";
  return (
    <button
      type="button"
      aria-label={`${stashed ? "Unstash" : "Stash"} ${thread.displayTitle}`}
      title={label}
      disabled={!stashed && !canStash}
      onClick={onClick}
      className="invisible ml-1 flex size-6 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-background hover:text-foreground focus-visible:visible disabled:pointer-events-none disabled:opacity-40 group-hover:visible"
    >
      <Icon
        name={stashed ? "ArrowTurnBackward" : "Layers"}
        className="size-3.5"
      />
    </button>
  );
}

/**
 * The session's status glyph doubling as its expand handle: hovering or
 * focusing it swaps the glyph for a chevron in the same 16px slot, so the
 * handle takes no space of its own.
 */
function StatusHandle({
  thread,
  expanded,
  onToggle,
}: {
  thread: PluginSidebarThread;
  expanded: boolean;
  onToggle: () => void;
}) {
  return (
    <button
      type="button"
      aria-expanded={expanded}
      aria-label={`${expanded ? "Collapse" : "Expand"} subagents of ${thread.displayTitle}`}
      onClick={onToggle}
      className="group/handle relative flex size-4 shrink-0 items-center justify-center rounded text-muted-foreground hover:text-foreground"
    >
      <span className="group-hover/handle:invisible group-focus-visible/handle:invisible">
        <StatusIndicator thread={thread} />
      </span>
      <Icon
        name="ChevronRight"
        className={cn(
          "invisible absolute size-3 transition-transform group-hover/handle:visible group-focus-visible/handle:visible",
          expanded && "rotate-90",
        )}
      />
    </button>
  );
}

/**
 * Context fill as a pie: an outlined circle filled as a wedge clockwise from
 * 12 o'clock. A pie, not an arc, so it never reads as the busy spinner.
 */
function ContextPie({ context }: { context: ContextDescription }) {
  // A stroke as wide as the circle's diameter, dashed to the fill, paints
  // the wedge.
  const radius = 2.5;
  const circumference = 2 * Math.PI * radius;
  return (
    <svg
      role="img"
      aria-label={context.title}
      viewBox="0 0 12 12"
      className="size-3 shrink-0 -rotate-90 text-muted-foreground"
    >
      <title>{context.title}</title>
      <circle
        cx="6"
        cy="6"
        r="5.5"
        fill="none"
        stroke="currentColor"
        strokeWidth={1}
      />
      <circle
        cx="6"
        cy="6"
        r={radius}
        fill="none"
        stroke="currentColor"
        strokeWidth={radius * 2}
        strokeDasharray={`${context.fill * circumference} ${circumference}`}
      />
    </svg>
  );
}

function AgentRow({
  agent,
  provider,
  meta,
  context,
  expander,
  depth,
  isActive,
  now,
  stash,
}: {
  agent: TreeAgent<PluginSidebarThread>;
  /** Undefined while the roster loads or for an unregistered provider id. */
  provider: Provider | undefined;
  /** Model, effort, fast mode, provider API; null until options load. */
  meta: AgentDescription | null;
  /** Null until usage loads, or when the provider reports no window. */
  context: ContextDescription | null;
  /** Set on a session with subagents: its status glyph becomes the expand handle. */
  expander: { expanded: boolean; onToggle: () => void } | null;
  depth: 0 | 1;
  isActive: boolean;
  now: number;
  /** Set on session rows only; subagents are stashed with their session. */
  stash: {
    stashed: boolean;
    canStash: boolean;
    onClick: () => void;
  } | null;
}) {
  const { thread } = agent;
  const navigate = useBbNavigate();
  // Plain clicks navigate in place; modified clicks keep the anchor's
  // browser behavior (new tab, copy link).
  const onClick = (event: MouseEvent<HTMLAnchorElement>) => {
    if (
      event.button !== 0 ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey
    ) {
      return;
    }
    event.preventDefault();
    navigate.toThread(thread.id);
  };
  return (
    <div
      className={cn(
        "group flex items-center rounded-md pr-1 text-sm text-foreground hover:bg-accent",
        // A subagent's status glyph sits under its session's provider icon:
        // the session's pl-2 + size-4 glyph + the link's pl-2 = 32px = pl-8.
        depth === 0 ? "pl-2" : "pl-8",
        isActive && "bg-accent font-medium",
        thread.isUnread && "font-medium",
      )}
    >
      {expander ? (
        <StatusHandle thread={thread} {...expander} />
      ) : (
        <StatusIndicator thread={thread} />
      )}
      <a
        href={thread.href}
        onClick={onClick}
        aria-current={isActive ? "page" : undefined}
        aria-label={thread.displayTitle}
        className="flex h-7 min-w-0 flex-1 items-center gap-2 pl-2"
      >
        <ProviderIcon
          providerKind="agent"
          provider={provider ?? { id: thread.providerId }}
          fallback="Bot"
          className="size-4 shrink-0 text-muted-foreground"
          aria-label={provider?.displayName ?? thread.providerId}
        />
        <span className="min-w-0 flex-1 truncate">
          <ThreadTitle threadId={thread.id} />
        </span>
        {meta ? (
          <span
            title={meta.title}
            className="flex min-w-0 max-w-[45%] items-center gap-1 text-xs font-normal text-muted-foreground"
          >
            <span className="truncate">{meta.label}</span>
            {meta.fast ? (
              <Icon name="Zap" aria-label="fast" className="size-3 shrink-0" />
            ) : null}
            {meta.route ? (
              <span className="truncate rounded border border-border px-1 text-[10px] leading-4">
                {meta.route}
              </span>
            ) : null}
          </span>
        ) : null}
        {context ? <ContextPie context={context} /> : null}
        <time
          dateTime={new Date(agent.activityAt).toISOString()}
          title={new Date(agent.activityAt).toLocaleString()}
          className="w-7 shrink-0 text-right text-xs font-normal tabular-nums text-muted-foreground"
        >
          {formatAge(agent.activityAt, now)}
        </time>
      </a>
      {stash ? <StashButton thread={thread} {...stash} /> : null}
      <ArchiveButton thread={thread} />
    </div>
  );
}

/**
 * bb's own Archive action for the thread, shown while the row is hovered or
 * the button has keyboard focus. Running bb's action keeps its behavior: the
 * confirmation when the thread has children, and the Undo toast.
 */
function ArchiveButton({ thread }: { thread: PluginSidebarThread }) {
  const [entry] = experimental_useThreadActions(
    {
      ...thread,
      environment: thread.environment?.id
        ? { id: thread.environment.id, path: thread.environment.path }
        : null,
    },
    { keys: ["bb--core/archive"] },
  );
  if (!entry) return null;
  const { action } = entry;
  return (
    <button
      type="button"
      aria-label={`${action.label} ${thread.displayTitle}`}
      title={action.label}
      onClick={() => void action.run()}
      className="invisible ml-1 flex size-6 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-background hover:text-foreground focus-visible:visible group-hover:visible"
    >
      <Icon name={action.icon ?? "Archive"} className="size-3.5" />
    </button>
  );
}

function AgentTree({ threadId }: { threadId: string }) {
  const { status, threads, projects } = experimental_useSidebarThreads();
  const { providers } = experimental_useProviders();
  const providerById = useMemo(
    () => new Map(providers.map((p) => [p.id, p])),
    [providers],
  );
  const executions = useThreadValues(threads, loadExecution);
  const contexts = useThreadValues(threads, loadContext);
  const contextOf = (thread: PluginSidebarThread) => {
    const usage = contexts.get(thread.id);
    return usage ? describeContext(usage) : null;
  };
  const models = useModelCatalog(threads);
  const metaOf = (thread: PluginSidebarThread): AgentDescription | null => {
    const execution = executions.get(thread.id);
    return execution
      ? describeAgent(
          execution,
          models.get(`${catalogKey(thread)}/${execution.model}`),
        )
      : null;
  };
  const { collapsed, toggle } = useCollapsed();
  const now = useNow();
  const { stashedAt, loaded, undoable, stash, unstash } = useStash(threads);
  const tree = useMemo(
    () => buildTree(threads, projects, now, stashedAt),
    [threads, projects, now, stashedAt],
  );
  // A session back in the list with a stash time was released by something
  // that needs the user; clear the stored stash so it stays back. Once per
  // session per mount, so a rejected write is not retried in a loop.
  const released = useRef(new Set<string>());
  useEffect(() => {
    for (const group of tree) {
      for (const session of group.sessions) {
        const id = session.thread.id;
        if (session.stashedAt !== null && !released.current.has(id)) {
          released.current.add(id);
          unstash(id);
        }
      }
    }
  });
  if (
    status !== "ready" ||
    (!loaded && threads.some((thread) => !thread.isHidden))
  ) {
    return (
      <p role="status" className="p-3 text-sm text-muted-foreground">
        {status === "error" ? "Couldn't load threads." : "Loading threads…"}
      </p>
    );
  }

  const renderSession = (
    session: TreeSession<PluginSidebarThread>,
    stashed: boolean,
  ) => {
    const sessionKey = `session:${session.thread.id}`;
    const sessionExpanded = !collapsed.has(sessionKey);
    return (
      <li key={session.thread.id}>
        <AgentRow
          agent={session}
          provider={providerById.get(session.thread.providerId)}
          meta={metaOf(session.thread)}
          context={contextOf(session.thread)}
          expander={
            session.subagents.length > 0
              ? {
                  expanded: sessionExpanded,
                  onToggle: () => toggle(sessionKey),
                }
              : null
          }
          depth={0}
          isActive={session.thread.id === threadId}
          now={now}
          stash={{
            stashed,
            canStash: isInactive(session),
            onClick: () =>
              stashed
                ? unstash(session.thread.id)
                : stash(session.thread.id),
          }}
        />
        {session.subagents.length > 0 && sessionExpanded ? (
          <ul className="group/branch relative">
            {/* Zed-style indent guide: one vertical rule under the
                session's status glyph (row pl-2 + half of size-4
                = 16px), brighter on hover and while the open
                thread is in this session. */}
            <span
              aria-hidden
              className={cn(
                "pointer-events-none absolute inset-y-0 left-[15.5px] w-px",
                [session, ...session.subagents].some(
                  (item) => item.thread.id === threadId,
                )
                  ? "bg-muted-foreground/60"
                  : "bg-border group-hover/branch:bg-muted-foreground/40",
              )}
            />
            {session.subagents.map((sub) => (
              <li key={sub.thread.id}>
                <AgentRow
                  agent={sub}
                  provider={providerById.get(sub.thread.providerId)}
                  meta={metaOf(sub.thread)}
                  context={contextOf(sub.thread)}
                  expander={null}
                  depth={1}
                  isActive={sub.thread.id === threadId}
                  now={now}
                  stash={null}
                />
              </li>
            ))}
          </ul>
        ) : null}
      </li>
    );
  };

  return (
    <nav aria-label="Agents" className="h-full overflow-y-auto p-2">
      {tree.map((group) => {
        const projectKey = `project:${group.project.id}`;
        const projectExpanded = !collapsed.has(projectKey);
        // Unlike other nodes, the Stashed row starts closed: its key in the
        // toggled set means open.
        const stashKey = `stash:${group.project.id}`;
        const stashOpen = collapsed.has(stashKey);
        const undo = group.stashed.find(
          (session) => session.thread.id === undoable,
        );
        const projectName =
          group.project.name +
          (group.machines.length > 0 ? ` [${group.machines.join(", ")}]` : "");
        return (
          <section key={group.project.id} className="mb-3">
            <h2 className="pb-1 text-xs font-medium text-muted-foreground">
              <button
                type="button"
                aria-expanded={projectExpanded}
                onClick={() => toggle(projectKey)}
                className="w-full truncate rounded px-2 text-left hover:text-foreground"
              >
                {projectName}
              </button>
            </h2>
            {projectExpanded ? (
              <ul>
                {group.sessions.map((session) => renderSession(session, false))}
                {group.stashed.length > 0 ? (
                  <li>
                    <div className="flex items-center rounded-md pr-1 text-xs text-muted-foreground hover:bg-accent">
                      <button
                        type="button"
                        aria-expanded={stashOpen}
                        onClick={() => toggle(stashKey)}
                        className="flex h-7 min-w-0 flex-1 items-center gap-2 pl-2 text-left hover:text-foreground"
                      >
                        <Icon name="Layers" className="size-4 shrink-0" />
                        <span>Stashed</span>
                        <span className="rounded-full bg-muted px-1.5 leading-4 tabular-nums">
                          {group.stashed.length}
                        </span>
                      </button>
                      {undo ? (
                        <button
                          type="button"
                          aria-label={`Undo stash of ${undo.thread.displayTitle}`}
                          onClick={() => unstash(undo.thread.id)}
                          className="rounded px-1.5 leading-6 text-foreground hover:bg-background"
                        >
                          Undo
                        </button>
                      ) : null}
                    </div>
                    {stashOpen ? (
                      <ul className="opacity-60 hover:opacity-100">
                        {group.stashed.map((session) =>
                          renderSession(session, true),
                        )}
                      </ul>
                    ) : null}
                  </li>
                ) : null}
              </ul>
            ) : null}
          </section>
        );
      })}
    </nav>
  );
}

export default definePluginApp((app) => {
  app.slots.experimental_tab({
    context: { kind: "thread" },
    availability: "fixed",
    id: "agent-tree",
    title: "Agents",
    icon: "Bot",
    layout: "flush",
    component: AgentTree,
  });
});
