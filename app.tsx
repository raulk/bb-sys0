// sys0 — the agent tree, as bb's sidebar thread list.
//
// One section per project, sessions sorted by activity, subagents one level
// down. Picked under Settings → Appearance → Sidebar thread list.
import { useEffect, useMemo, useRef, useState } from "react";
import type { MouseEvent, ReactNode } from "react";
import {
  definePluginApp,
  experimental_ProviderIcon as ProviderIcon,
  experimental_useProviders,
  experimental_useSidebarThreads,
  experimental_useThreadActions,
  experimental_ThreadActionsContextMenu as ThreadActionsContextMenu,
  experimental_THREAD_ACTION_GROUPS as THREAD_ACTION_GROUPS,
  ThreadTitle,
  useBbNavigate,
  useSdk,
  useSidebarThreadDraft,
  useSidebarThreadShortcut,
  type PluginProvidersState,
  type PluginThreadActionsInlineItem,
  type PluginThreadListProps,
  type PluginSidebarThread,
} from "@get-bb/plugin-sdk/app";
import { Pulse, Ring } from "loading-dev";
import { Icon } from "@/components/ui/icon";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import {
  describeAgent,
  describeContext,
  type AgentContextUsage,
  type AgentDescription,
  type AgentExecution,
  type AgentModel,
  type ContextDescription,
} from "./agent-meta";
import {
  buildTree,
  formatAge,
  isInactive,
  type TreeAgent,
  type TreeSession,
} from "./tree";
import { STATUS_LABELS, statusGlyph } from "./row";
import { StashWrites } from "./stash";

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

/** A read whose result every mount of the list shares. */
interface Read<R> {
  version: string;
  /** Null for a failed or empty read. */
  value: Promise<R | null>;
  /** Set once `value` resolves to a value, so a new mount starts with it. */
  settled?: R;
}

/**
 * Values read from bb per key (a thread, or a provider on a machine). The
 * reads live at module level, so a remounted list shows what earlier mounts
 * read and rereads only what changed.
 */
interface ReadSource<R> {
  reads: Map<string, Read<R>>;
  key: (thread: PluginSidebarThread) => string;
  /** The key is reread when this changes. */
  version: (thread: PluginSidebarThread) => string;
  /** Reread each key once per mount too, showing the earlier value meanwhile. */
  refreshOnMount: boolean;
  load: (sdk: Sdk, thread: PluginSidebarThread) => Promise<R | null | undefined>;
}

/**
 * The source's values for the visible threads, by key. A failed or empty
 * read leaves the key out until its version changes; a response a newer read
 * of the key has superseded is dropped. Keys no visible thread has are
 * forgotten.
 */
function useReads<R>(
  source: ReadSource<R>,
  threads: readonly PluginSidebarThread[],
): ReadonlyMap<string, R> {
  const sdk = useSdk();
  const [values, setValues] = useState<ReadonlyMap<string, R>>(
    () =>
      new Map(
        [...source.reads].flatMap(([key, read]) =>
          read.settled === undefined ? [] : [[key, read.settled] as const],
        ),
      ),
  );
  // The read this mount listens to per key, so a render never listens twice.
  const listening = useRef(new Map<string, Read<R>>());
  useEffect(() => {
    const live = new Set<string>();
    for (const thread of threads) {
      if (thread.isHidden) continue;
      const key = source.key(thread);
      live.add(key);
      const version = source.version(thread);
      let read = source.reads.get(key);
      if (
        read?.version !== version ||
        (source.refreshOnMount && !listening.current.has(key))
      ) {
        const next: Read<R> = {
          version,
          value: source.load(sdk, thread).then(
            (value) => value ?? null,
            () => null,
          ),
        };
        void next.value.then((value) => {
          if (value !== null) next.settled = value;
        });
        source.reads.set(key, next);
        read = next;
      }
      if (listening.current.get(key) === read) continue;
      listening.current.set(key, read);
      const current = read;
      void current.value.then((value) => {
        if (value === null || source.reads.get(key) !== current) return;
        setValues((prev) =>
          prev.get(key) === value ? prev : new Map(prev).set(key, value),
        );
      });
    }
    // An empty list is the sidebar still loading, not every thread gone.
    if (live.size > 0) {
      for (const key of source.reads.keys()) {
        if (!live.has(key)) source.reads.delete(key);
      }
    }
  }, [sdk, source, threads]);
  return values;
}

/** A thread's next-turn options and context both move when a turn ends. */
const threadVersion = (thread: PluginSidebarThread) =>
  `${thread.updatedAt}/${thread.status}`;

/** The model, effort and tier each thread's next turn runs with. */
const executions: ReadSource<AgentExecution> = {
  reads: new Map(),
  key: (thread) => thread.id,
  version: threadVersion,
  refreshOnMount: false,
  load: (sdk, thread) =>
    sdk.threads.defaultExecutionOptions({ threadId: thread.id }),
};

/** Each thread's context usage; empty before its first reported turn. */
const contexts: ReadSource<AgentContextUsage> = {
  reads: new Map(),
  key: (thread) => thread.id,
  version: threadVersion,
  refreshOnMount: false,
  load: async (sdk, thread) =>
    (await sdk.threads.context({ threadId: thread.id })).usage,
};

/** One catalog per provider and machine: `<providerId>@<hostId>`. */
const catalogKey = (thread: PluginSidebarThread) =>
  `${thread.providerId}@${thread.host?.id ?? ""}`;

/**
 * Model catalog entries by model id, per `catalogKey`. Catalogs are
 * host-scoped (Pi's lists the routes configured on that machine), so each
 * provider's catalog is read per machine its threads run on. Nothing about a
 * thread says its catalog changed, so each mount rereads it.
 */
const catalogs: ReadSource<ReadonlyMap<string, AgentModel>> = {
  reads: new Map(),
  key: catalogKey,
  version: () => "",
  refreshOnMount: true,
  load: async (sdk, thread) => {
    const scope = thread.host ? { hostId: thread.host.id } : {};
    const { models } = await sdk.providers.models({
      providerId: thread.providerId,
      ...scope,
    });
    return new Map(models.map((entry) => [entry.model, entry]));
  },
};


/**
 * One glyph for the thread's state, no text (see `statusGlyph` for the
 * order): a pulse while it waits on the user, a spinner while it works, a
 * red dot for failed work, a pencil for an unsent draft, a dot for unread
 * work, and a faint dot when idle. The accessible name is bb's own
 * indicator label, or names the draft.
 */
function StatusIndicator({ thread }: { thread: PluginSidebarThread }) {
  const { hasUnsubmittedDraft } = useSidebarThreadDraft(thread.id);
  const glyph = statusGlyph(thread, hasUnsubmittedDraft);
  return (
    // The spinners draw with role="presentation", so the wrapper carries the name.
    <span
      role="img"
      aria-label={
        glyph === "draft"
          ? "Unsent draft"
          : (thread.indicatorLabel ?? thread.runtimeStatus)
      }
      className="flex size-4 shrink-0 items-center justify-center"
    >
      {glyph === "waiting" ? (
        <Pulse size={14} className="text-amber-500" />
      ) : glyph === "running" ? (
        <Ring size={14} />
      ) : glyph === "draft" ? (
        <Icon name="Edit" className="size-3.5 text-muted-foreground" />
      ) : (
        <span
          className={cn(
            "size-1.5 rounded-full",
            glyph === "error"
              ? "bg-destructive"
              : glyph === "unread"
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
 * metadata, plus the writes. `read` holds the ids whose read has settled; a
 * failed read counts as no stash. Writes apply locally first and fall back
 * as `StashWrites` says if bb rejects them. Another browser's changes show
 * after a reload.
 */
function useStash(threads: readonly PluginSidebarThread[]) {
  const sdk = useSdk();
  const [stashedAt, setStashedAt] = useState<ReadonlyMap<string, number>>(
    () => new Map(),
  );
  const [read, setRead] = useState<ReadonlySet<string>>(() => new Set());
  const [undoable, setUndoable] = useState<string | null>(null);
  const requested = useRef(new Set<string>());
  const writes = useRef(new StashWrites());
  useEffect(() => {
    const ids = threads
      .filter((t) => !t.isHidden && !requested.current.has(t.id))
      .map((t) => t.id);
    for (const id of ids) requested.current.add(id);
    for (let i = 0; i < ids.length; i += METADATA_BATCH) {
      const threadIds = ids.slice(i, i + METADATA_BATCH);
      void sdk.threads
        .experimental_listPluginMetadata({ threadIds })
        .then(
          ({ threads: rows }) => {
            const found = rows.flatMap(({ threadId, metadata }) => {
              const at = metadata[STASHED_AT];
              return typeof at === "number" ? [[threadId, at] as const] : [];
            });
            if (found.length > 0) {
              setStashedAt((prev) => new Map([...prev, ...found]));
            }
          },
          () => {},
        )
        .then(() => setRead((prev) => new Set([...prev, ...threadIds])));
    }
  }, [sdk, threads]);
  useEffect(() => {
    if (undoable === null) return;
    const id = setTimeout(() => setUndoable(null), UNDO_MS);
    return () => clearTimeout(id);
  }, [undoable]);

  const show = (threadId: string, at: number | null) =>
    setStashedAt((prev) => {
      const next = new Map(prev);
      if (at === null) next.delete(threadId);
      else next.set(threadId, at);
      return next;
    });
  const write = (threadId: string, at: number | null) => {
    const sent = writes.current.begin(
      threadId,
      stashedAt.get(threadId) ?? null,
      at,
    );
    show(threadId, at);
    const settle = (accepted: boolean) =>
      show(threadId, writes.current.settle(threadId, sent, accepted));
    sdk.threads
      .updatePluginMetadata(
        at === null
          ? { threadId, remove: [STASHED_AT] }
          : { threadId, set: { [STASHED_AT]: at } },
      )
      .then(
        () => settle(true),
        () => settle(false),
      );
  };
  return {
    stashedAt,
    read,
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
      className="flex size-6 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-background hover:text-foreground disabled:pointer-events-none disabled:opacity-40"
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
      className="group/handle relative z-10 flex size-4 shrink-0 items-center justify-center rounded text-muted-foreground hover:text-foreground"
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
      aria-label={`Context ${context.percent}`}
      viewBox="0 0 12 12"
      className="size-3 shrink-0 -rotate-90 text-muted-foreground"
    >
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

/** The thread as bb's thread menus and actions address it. */
const actionTarget = (thread: PluginSidebarThread) => ({
  ...thread,
  environment: thread.environment?.id
    ? { id: thread.environment.id, path: thread.environment.path }
    : null,
});

/** Stash or unstash as an entry in bb's thread menu for this row. */
function stashMenuItem(
  stash: NonNullable<AgentRowProps["stash"]>,
): PluginThreadActionsInlineItem {
  return {
    key: "sys0-stash",
    group: THREAD_ACTION_GROUPS.organize,
    action: {
      label: stash.stashed ? "Unstash" : "Stash",
      detail:
        stash.stashed || stash.canStash
          ? undefined
          : "Only inactive sessions can be stashed",
      icon: stash.stashed ? "ArrowTurnBackward" : "Layers",
      disabled: !stash.stashed && !stash.canStash,
      run: stash.onClick,
    },
  };
}

interface AgentRowProps {
  agent: TreeAgent<PluginSidebarThread>;
  /** Undefined while the roster loads or for an unregistered provider id. */
  provider: Provider | undefined;
  /** Model, effort, fast mode, provider API, for the tooltip; null until options load. */
  meta: AgentDescription | null;
  /**
   * For the tooltip, and drawn on the row past half the window. Null until
   * usage loads, or when the provider reports no window.
   */
  context: ContextDescription | null;
  /**
   * Set on a session with subagents. Wide: the status glyph doubles as the
   * expand handle on hover. Compact (touch): a trailing count-and-chevron
   * button, since nothing hovers.
   */
  expander: { expanded: boolean; onToggle: () => void; count: number } | null;
  depth: 0 | 1;
  isActive: boolean;
  /** `agent.activityAt` as shown, e.g. "5m". */
  age: string;
  /** Set on session rows only; subagents are stashed with their session. */
  stash: {
    stashed: boolean;
    canStash: boolean;
    onClick: () => void;
  } | null;
  /** bb's compact (mobile) layout: taller rows, actions only in the long-press menu. */
  compact: boolean;
  /** Closes the mobile drawer; called after the row opens its thread. */
  onNavigate: () => void;
}

function AgentRow({
  agent,
  provider,
  meta,
  context,
  expander,
  depth,
  isActive,
  age,
  stash,
  compact,
  onNavigate,
}: AgentRowProps) {
  const { thread } = agent;
  const navigate = useBbNavigate();
  const shortcut = useSidebarThreadShortcut(thread.id);
  // The card anchors on the link, which ends before the time; it is pushed
  // past the row's right edge, measured as it opens.
  const rowRef = useRef<HTMLDivElement>(null);
  const linkRef = useRef<HTMLAnchorElement>(null);
  const [cardOffset, setCardOffset] = useState(CARD_GAP);
  const placeCard = (open: boolean) => {
    if (!open) return;
    const row = rowRef.current!.getBoundingClientRect();
    const link = linkRef.current!.getBoundingClientRect();
    setCardOffset(row.right - link.right + CARD_GAP);
  };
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
    onNavigate();
  };
  return (
    <ThreadActionsContextMenu
      thread={actionTarget(thread)}
      inline={stash ? [stashMenuItem(stash)] : undefined}
    >
      <div
        ref={rowRef}
        className={cn(
          // A named group: bb's sidebar container is itself a `.group`, so
          // plain group-hover would light every row at once.
          "group/row relative flex items-center rounded-md pr-1 text-sm text-foreground hover:bg-accent",
          // A subagent's status glyph sits under its session's provider icon:
          // the session's pl-1 + size-4 glyph + the link's pl-1 = 24px = pl-6.
          depth === 0 ? "pl-1" : "pl-6",
          isActive && "bg-accent font-medium",
          thread.isUnread && "font-medium",
          // Long-press opens the menu; keep the browser's own callout and
          // text selection out of the way.
          compact &&
            "select-none [-webkit-touch-callout:none] [-webkit-tap-highlight-color:transparent]",
        )}
      >
        {expander && !compact ? (
          <StatusHandle thread={thread} {...expander} />
        ) : (
          <StatusIndicator thread={thread} />
        )}
        <Tooltip onOpenChange={placeCard}>
          <TooltipTrigger asChild>
            <a
              ref={linkRef}
              href={thread.href}
              onClick={onClick}
              aria-current={isActive ? "page" : undefined}
              aria-label={thread.displayTitle}
              aria-keyshortcuts={shortcut?.ariaKeyshortcuts}
              // bb's thread shortcuts (numbered jumps, next, previous) find
              // rows by these attributes.
              data-sidebar-thread-shortcut-target=""
              data-sidebar-thread-id={thread.id}
              className={cn(
                "flex min-w-0 flex-1 items-center gap-2",
                // A stretched link: its ::after covers the whole row, so the
                // time and the row's padding open the thread too, and the
                // controls drawn over it (z-10) keep their own clicks.
                "after:absolute after:inset-0 after:rounded-md after:content-['']",
                // Subagent rows: the glyph's centre sits 20px from the guide
                // (12px → 32px) and 20px from the icon (32px → 52px), so the
                // gaps either side of any glyph, dot or spinner, match, while
                // the glyph stays centred under the session's provider icon.
                depth === 0 ? "pl-1" : "pl-3",
                compact ? "h-10" : "h-7",
              )}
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
              {context?.onRow ? <ContextPie context={context} /> : null}
            </a>
          </TooltipTrigger>
          <AgentTooltip
            thread={thread}
            provider={provider}
            meta={meta}
            context={context}
            activityAt={agent.activityAt}
            sideOffset={cardOffset}
          />
        </Tooltip>
        {compact && expander ? (
          <button
            type="button"
            aria-expanded={expander.expanded}
            aria-label={`${expander.expanded ? "Collapse" : "Expand"} subagents of ${thread.displayTitle}`}
            onClick={expander.onToggle}
            className="relative z-10 ml-1 flex h-10 shrink-0 items-center gap-0.5 rounded-md px-1 text-xs text-muted-foreground active:bg-background"
          >
            <span className="rounded-full bg-muted px-1.5 leading-4 tabular-nums">
              {expander.count}
            </span>
            <Icon
              name="ChevronRight"
              className={cn("size-3.5", expander.expanded && "rotate-90")}
            />
          </button>
        ) : null}
        {/* Outside the link so the compact expander can sit before it;
            the link's stretched ::after still makes it open the thread. */}
        {shortcut ? (
          <kbd className="ml-2 shrink-0 rounded border border-border px-1 text-[10px] font-normal leading-4 text-muted-foreground">
            {shortcut.label}
          </kbd>
        ) : (
          <time
            dateTime={new Date(agent.activityAt).toISOString()}
            className="ml-2 w-7 shrink-0 text-right text-xs font-normal tabular-nums text-muted-foreground"
          >
            {age}
          </time>
        )}
        {compact ? null : (
          // Drawn over the row's right end on hover or keyboard focus, so
          // the hidden buttons take no width from the title.
          <span className="invisible absolute inset-y-0 right-1 z-10 flex items-center gap-0.5 rounded-md bg-accent pl-1 group-focus-within/row:visible group-hover/row:visible">
            {stash ? <StashButton thread={thread} {...stash} /> : null}
            <ArchiveButton thread={thread} />
          </span>
        )}
      </div>
    </ThreadActionsContextMenu>
  );
}

// The gap between the row's right edge and its card.
const CARD_GAP = 8;

// Absolute time for the tooltip's Active line; the row shows the age.
const ACTIVITY_FORMAT = new Intl.DateTimeFormat(undefined, {
  dateStyle: "medium",
  timeStyle: "short",
});

/**
 * The row's hover card: the full title, the status in words, then what the
 * row leaves out (model, effort, fast mode, provider API, context, last
 * activity) as a label column beside a value column. Radix mounts it only
 * while open, so the draft lookup runs for one row at a time. Lines whose
 * data has not loaded are left out.
 */
function AgentTooltip({
  thread,
  provider,
  meta,
  context,
  activityAt,
  sideOffset,
}: {
  thread: PluginSidebarThread;
  provider: Provider | undefined;
  meta: AgentDescription | null;
  context: ContextDescription | null;
  activityAt: number;
  sideOffset: number;
}) {
  return (
    <TooltipContent
      side="right"
      align="start"
      sideOffset={sideOffset}
      // A card rather than bb's one-line chip. A ring and shadow, not a
      // border, edge it. A neighbouring row's card swaps in without the
      // entrance animation (Radix marks it instant-open), so moving down
      // the list reads as one card updating.
      className="w-72 rounded-lg bg-popover p-0 text-popover-foreground shadow-lg ring-1 ring-border data-[state=instant-open]:animate-none"
    >
      <div className="flex flex-col gap-1 px-3 pt-2.5 pb-2">
        <p className="line-clamp-3 text-sm font-medium leading-5 text-balance">
          {thread.displayTitle}
        </p>
        <p className="flex items-center gap-1.5 text-muted-foreground">
          <StatusIndicator thread={thread} />
          <StatusLabel thread={thread} />
        </p>
      </div>
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-4 gap-y-1.5 border-t border-border px-3 pt-2 pb-2.5">
        <TooltipLine label="Agent">
          {provider?.displayName ?? thread.providerId}
        </TooltipLine>
        {meta ? (
          <TooltipLine label="Model">
            <span className="truncate">{meta.model}</span>
            {meta.fast ? (
              <span className="inline-flex shrink-0 items-center gap-0.5 rounded-full bg-muted px-1.5 leading-4">
                <Icon name="Zap" className="size-3" />
                Fast
              </span>
            ) : null}
          </TooltipLine>
        ) : null}
        {meta?.effort ? (
          <TooltipLine label="Effort">{meta.effort}</TooltipLine>
        ) : null}
        {meta?.route ? (
          <TooltipLine label="API">{meta.route}</TooltipLine>
        ) : null}
        {context ? (
          <TooltipLine label="Context">
            <ContextPie context={context} />
            <span className="tabular-nums">{context.percent}</span>
            <span className="truncate text-muted-foreground tabular-nums">
              {context.tokens}
            </span>
          </TooltipLine>
        ) : null}
        <TooltipLine label="Active">
          <span className="tabular-nums">
            {ACTIVITY_FORMAT.format(activityAt)}
          </span>
        </TooltipLine>
      </dl>
    </TooltipContent>
  );
}

function TooltipLine({ label, children }: { label: string; children: ReactNode }) {
  return (
    <>
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="flex min-w-0 items-center gap-1.5">{children}</dd>
    </>
  );
}

/** The status glyph's meaning in words, beside the glyph in the tooltip. */
function StatusLabel({ thread }: { thread: PluginSidebarThread }) {
  const { hasUnsubmittedDraft } = useSidebarThreadDraft(thread.id);
  return <>{STATUS_LABELS[statusGlyph(thread, hasUnsubmittedDraft)]}</>;
}

/**
 * bb's own Archive action for the thread, in the row's hover overlay. Running bb's action keeps its behavior: the
 * confirmation when the thread has children, and the Undo toast.
 */
function ArchiveButton({ thread }: { thread: PluginSidebarThread }) {
  const [entry] = experimental_useThreadActions(actionTarget(thread), {
    keys: ["bb--core/archive"],
  });
  if (!entry) return null;
  const { action } = entry;
  return (
    <button
      type="button"
      aria-label={`${action.label} ${thread.displayTitle}`}
      title={action.label}
      onClick={() => void action.run()}
      className="flex size-6 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-background hover:text-foreground"
    >
      <Icon name={action.icon ?? "Archive"} className="size-3.5" />
    </button>
  );
}

/**
 * The sidebar's thread list: bb renders it in the sidebar's scroll area, with
 * New thread, the navigation and the footer still its own.
 */
function ThreadList({
  activeThreadId,
  isCompactViewport: compact,
  onNavigate,
}: PluginThreadListProps) {
  const { status, threads, projects } = experimental_useSidebarThreads();
  const { providers } = experimental_useProviders();
  const providerById = useMemo(
    () => new Map(providers.map((p) => [p.id, p])),
    [providers],
  );
  const executionOf = useReads(executions, threads);
  const usageOf = useReads(contexts, threads);
  const contextOf = (thread: PluginSidebarThread) => {
    const usage = usageOf.get(thread.id);
    return usage ? describeContext(usage) : null;
  };
  const catalogOf = useReads(catalogs, threads);
  const metaOf = (thread: PluginSidebarThread): AgentDescription | null => {
    const execution = executionOf.get(thread.id);
    return execution
      ? describeAgent(
          execution,
          catalogOf.get(catalogKey(thread))?.get(execution.model),
        )
      : null;
  };
  const { collapsed, toggle } = useCollapsed();
  const now = useNow();
  const { stashedAt, read, undoable, stash, unstash } = useStash(threads);
  const tree = useMemo(() => {
    const unread = new Set(
      threads.filter((t) => !t.isHidden && !read.has(t.id)).map((t) => t.id),
    );
    return buildTree(threads, projects, now, stashedAt, unread);
  }, [threads, projects, now, stashedAt, read]);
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
  // Until the first stash read settles every session is unread, so the list
  // would show bare project headers.
  if (
    status !== "ready" ||
    (read.size === 0 && threads.some((thread) => !thread.isHidden))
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
                  count: session.subagents.length,
                }
              : null
          }
          depth={0}
          isActive={session.thread.id === activeThreadId}
          age={formatAge(session.activityAt, now)}
          compact={compact}
          onNavigate={onNavigate}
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
                session's status glyph (row pl-1 + half of size-4
                = 12px), drawn on the whole pixel 11–12px so it stays
                crisp on 1x screens and its right edge sits exactly 20px
                from the subagent glyph's centre, like the icon.
                Brighter on hover and while the open thread is in this
                session. */}
            <span
              aria-hidden
              className={cn(
                "pointer-events-none absolute inset-y-0 left-[11px] w-px",
                [session, ...session.subagents].some(
                  (item) => item.thread.id === activeThreadId,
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
                  isActive={sub.thread.id === activeThreadId}
                  age={formatAge(sub.activityAt, now)}
                  compact={compact}
                  onNavigate={onNavigate}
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
    // Hovering a row waits 500ms for its card; once one shows, the next
    // row's opens at once (Radix's skip delay).
    <TooltipProvider delayDuration={500}>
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
                  className="w-full truncate rounded px-1 text-left hover:text-foreground"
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
                          className="flex h-7 min-w-0 flex-1 items-center gap-2 pl-1 text-left hover:text-foreground"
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
    </TooltipProvider>
  );
}

export default definePluginApp((app) => {
  app.slots.experimental_threadList({
    id: "tree",
    title: "sys0 agent tree",
    description:
      "Projects, sessions by activity with their subagents, stash.",
    component: ThreadList,
  });
});
