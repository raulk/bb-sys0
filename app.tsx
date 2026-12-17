// sys0 — the agent tree, as bb's sidebar thread list.
//
// Three blocks: Focus (what the user dropped there, in their order), Active
// (sessions with recent activity or that need you) and All (the rest), each
// grouped by project in bb's project order (drag a header to reorder), or,
// picked from the Options menu, one flat list across projects with the
// project name before each session. Within a project, the user's
// workstreams (layout.ts) come first, then its loose sessions. Every thread nests
// under the thread that spawned it, at any depth. Picked under Settings → Appearance → Sidebar thread list.
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type {
  DragEvent,
  KeyboardEvent,
  MouseEvent,
  ReactNode,
} from "react";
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
  type PluginSidebarProject,
  type PluginSidebarThread,
} from "@get-bb/plugin-sdk/app";
import * as ContextMenu from "@radix-ui/react-context-menu";
import * as Dialog from "@radix-ui/react-dialog";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import { Slide } from "loading-dev";
import { Icon } from "@/components/ui/icon";
import { TextShimmer } from "@/components/ui/text-shimmer";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { usePortalScopeProps } from "@/lib/portal-scope";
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
  ACTIVE_WINDOW_MS,
  AGE_BUCKET_LABELS,
  railStrength,
  bucketSessions,
  ancestorIds,
  buildTree,
  flattenGroups,
  formatAge,
  isUnreadSession,
  splitByRead,
  moveProject,
  subtreeThreads,
  type TreeNode,
  type TreeProjectGroup,
} from "./tree";
import {
  RAIL_LABELS,
  STATUS_LABELS,
  railState,
  rollupGlyph,
  statusGlyph,
  type RailState,
  type StatusGlyph,
} from "./row";
import {
  linePath,
  traceRuns,
  wigglePath,
  type TraceRun,
  type Wiggle,
} from "./trace";
import {
  placeLayout,
  threadKey,
  wsKey,
  type FocusItem,
  type FocusKey,
  type PlacedProjectGroup,
  type WorkstreamGroup,
} from "./layout";
import type { ClientOp } from "./layout";
import {
  ArchiveWorkstreamDialog,
  WorkstreamContextMenu,
  WorkstreamNameDialog,
  focusAction,
  projectNames,
  requestArchiveWorkstream,
  useListMounted,
  requestWorkstreamName,
  useActionData,
  useLayoutDoc,
  workstreamAction,
  type ActionData,
} from "./workstreams";

/** A session's line stops this short of the next session's. */
const SESSION_GAP = 2;

/**
 * Where a row's line runs, in px from the list's left edge: a session's in
 * the list's left padding, a sub-agent's under its parent's status slot,
 * left of its own row so no row's pill covers it. A session's 2px line sits
 * on a whole pixel and a sub-agent's 1px line on the half pixel, so both
 * stay crisp.
 */
const traceX = (depth: number) =>
  depth === 0 ? -4 : indentOf(depth - 1) + ROW_PAD + STATUS_SLOT / 2 - 0.5;

/** Line weight: 2px for a session's own row, 1px for its sub-agents'. */
const traceWidth = (root: boolean) => (root ? 2 : 1);

/**
 * How each state draws on the line: colour, dashes, and a wiggle for the
 * states that need one. Weight comes from the row's depth (`traceWidth`).
 *   running     yellow wave, travelling down fast
 *   delegating  lighter yellow, longer and gentler wave, travelling slowly
 *   waiting     amber zigzag, pulsing
 *   error       red dashes
 *   unread      green dots
 *   idle        a plain 1px line, fading with the session's age
 */
const TRACE_STYLES: Record<
  RailState,
  {
    className: string;
    dash?: string;
    wiggle?: Wiggle;
    /** Seconds per wavelength travelled; still when absent. */
    period?: number;
  }
> = {
  running: {
    className: "text-yellow-400",
    wiggle: { amplitude: 2, wavelength: 8, shape: "sine" },
    period: 0.6,
  },
  delegating: {
    className: "text-yellow-400 opacity-60",
    wiggle: { amplitude: 1.5, wavelength: 14, shape: "sine" },
    period: 2,
  },
  waiting: {
    className: "animate-pulse text-amber-500",
    wiggle: { amplitude: 2, wavelength: 7, shape: "zigzag" },
  },
  error: { className: "text-destructive", dash: "3 3" },
  // Round caps on zero-length dashes: dots one weight up from the line's.
  unread: { className: "text-green-500", dash: "0 5" },
  idle: { className: "text-foreground" },
};

/** Phases a travelling wave steps through per wavelength. */
const WAVE_FRAMES = 8;

/**
 * A session's status line: one SVG path down its visible rows, stepping on
 * a diagonal wherever the indent changes, as Fumadocs draws its table of
 * contents. The rows carry their state and depth as data attributes; this
 * measures them after every render and whenever the session resizes, and
 * redraws only when the geometry changed. Each stretch in one state is one
 * path, so dashes and dots run on unbroken across rows.
 */
function SessionTrace({ strength }: { strength: number }) {
  const ref = useRef<SVGSVGElement>(null);
  // Runs split on state and on weight: "running:root", "idle:child".
  const [runs, setRuns] = useState<TraceRun<`${RailState}:${"root" | "child"}`>[]>([]);
  const measure = useRef(() => {});
  measure.current = () => {
    const session = ref.current?.parentElement;
    if (!session) return;
    const origin = session.getBoundingClientRect().top;
    const rows = Array.from(
      session.querySelectorAll<HTMLElement>("[data-sys0-trace]"),
    ).map((row) => {
      const box = row.getBoundingClientRect();
      return {
        x: traceX(Number(row.dataset.sys0Depth)),
        top: Math.round(box.top - origin),
        bottom: Math.round(box.bottom - origin),
        state: `${row.dataset.sys0Trace as RailState}:${
          row.dataset.sys0Depth === "0" ? "root" : "child"
        }` as const,
      };
    });
    const next = traceRuns(rows, SESSION_GAP);
    setRuns((prev) =>
      JSON.stringify(prev) === JSON.stringify(next) ? prev : next,
    );
  };
  useLayoutEffect(() => measure.current());
  useLayoutEffect(() => {
    const session = ref.current?.parentElement;
    if (!session) return;
    const observer = new ResizeObserver(() => measure.current());
    observer.observe(session);
    return () => observer.disconnect();
  }, []);
  const still = useReducedMotion();
  return (
    <svg
      ref={ref}
      aria-hidden
      width="1"
      height="1"
      className="pointer-events-none absolute left-0 top-0 overflow-visible"
    >
      {runs.map((run, index) => {
        const [state, level] = run.state.split(":") as [RailState, string];
        const style = TRACE_STYLES[state];
        const width = traceWidth(level === "root") + (state === "unread" ? 1 : 0);
        const wiggle = style.wiggle;
        const d = wiggle ? wigglePath(run.points, wiggle) : linePath(run.points);
        return (
          <path
            key={index}
            d={d}
            fill="none"
            stroke="currentColor"
            strokeWidth={width}
            strokeDasharray={style.dash}
            strokeLinecap={style.dash ? "round" : "butt"}
            strokeLinejoin="round"
            style={state === "idle" ? { opacity: strength } : undefined}
            className={style.className}
          >
            {wiggle && style.period && !still ? (
              <animate
                attributeName="d"
                dur={`${style.period}s`}
                repeatCount="indefinite"
                values={Array.from({ length: WAVE_FRAMES + 1 }, (_, k) =>
                  wigglePath(run.points, wiggle, (k / WAVE_FRAMES) * wiggle.wavelength),
                ).join(";")}
              />
            ) : null}
          </path>
        );
      })}
    </svg>
  );
}

/** Whether the user asked for reduced motion; follows the setting live. */
function useReducedMotion(): boolean {
  const [reduced, setReduced] = useState(
    () => window.matchMedia("(prefers-reduced-motion: reduce)").matches,
  );
  useEffect(() => {
    const query = window.matchMedia("(prefers-reduced-motion: reduce)");
    const update = () => setReduced(query.matches);
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);
  return reduced;
}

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


/** The row's status (see `statusGlyph` for the order). */
function useStatusGlyph(thread: PluginSidebarThread): StatusGlyph {
  const { hasUnsubmittedDraft } = useSidebarThreadDraft(thread.id);
  return statusGlyph(thread, hasUnsubmittedDraft);
}

/**
 * The row's title. A running thread's title shimmers in place of a spinner;
 * it shows as plain text then, since the shimmer measures a string, so
 * mention chips return when the thread stops.
 */
function RowTitle({
  thread,
  glyph,
}: {
  thread: PluginSidebarThread;
  glyph: StatusGlyph;
}) {
  return glyph === "running" ? (
    <TextShimmer className="min-w-0 flex-1 truncate">
      {thread.displayTitle}
    </TextShimmer>
  ) : (
    <span className="min-w-0 flex-1 truncate">
      <ThreadTitle threadId={thread.id} />
    </span>
  );
}

/**
 * The status slot left of the title: a pulsing amber dot while the thread
 * waits on the user, a red dot for failed work, a pencil for an unsent
 * draft, a dot for unread work, and loading.dev's Slide while the thread
 * works (its title shimmers too). Empty when idle, so a list at rest carries
 * no marks. The accessible name is bb's own indicator label, or names the
 * draft.
 */
function StatusIndicator({
  thread,
  glyph,
}: {
  thread: PluginSidebarThread;
  glyph: StatusGlyph;
}) {
  return (
    // Slide is aria-hidden, so the wrapper carries the name.
    <span
      role="img"
      aria-label={
        glyph === "draft"
          ? "Unsent draft"
          : (thread.indicatorLabel ?? thread.runtimeStatus)
      }
      className="flex size-3 shrink-0 items-center justify-center"
    >
      {glyph === "idle" ? null : glyph === "running" ? (
        <Slide size={12} />
      ) : glyph === "draft" ? (
        <Icon name="Edit" className="size-2.5 text-muted-foreground" />
      ) : (
        <span
          className={cn(
            "size-1.5 rounded-full",
            glyph === "waiting"
              ? "animate-pulse bg-amber-500"
              : glyph === "error"
                ? "bg-destructive"
                : "bg-primary",
          )}
        />
      )}
    </span>
  );
}

// Collapsed node keys persist per browser, so every reload shows the same
// tree: "block:<active|all>", "project:<id>" (All), "active-project:<id>"
// (Active) and "session:<id>" for any thread with children.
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
  const update = (change: (next: Set<string>) => boolean) =>
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (!change(next)) return prev;
      localStorage.setItem(COLLAPSED_STORAGE_KEY, JSON.stringify([...next]));
      return next;
    });
  const toggle = (key: string) =>
    update((next) => {
      if (!next.delete(key)) next.add(key);
      return true;
    });
  /** Expands every node in `keys`, e.g. the path down to the open thread. */
  const expand = (keys: readonly string[]) =>
    update((next) =>
      keys.reduce((changed, key) => next.delete(key) || changed, false),
    );
  return { collapsed, toggle, expand };
}

/**
 * How each block lists its sessions: grouped under project headers, or one
 * flat list across projects with the project name before each session.
 * Persists per browser, like the collapsed nodes.
 */
type Layout = "project" | "flat";
const LAYOUT_STORAGE_KEY = "sys0:layout";
const LAYOUT_LABELS: Record<Layout, string> = {
  project: "Group by project",
  flat: "Flat list",
};

function useLayout() {
  const [layout, setLayoutState] = useState<Layout>(() => {
    try {
      return localStorage.getItem(LAYOUT_STORAGE_KEY) === "flat"
        ? "flat"
        : "project";
    } catch {
      return "project";
    }
  });
  const setLayout = (next: Layout) => {
    setLayoutState(next);
    try {
      localStorage.setItem(LAYOUT_STORAGE_KEY, next);
    } catch {
      // Storage unavailable: the choice lasts for this page only.
    }
  };
  return { layout, setLayout };
}

/** The list's Options menu, at the end of the top block's header. */
function OptionsMenu({
  layout,
  onLayout,
  compact,
}: {
  layout: Layout;
  onLayout: (layout: Layout) => void;
  compact: boolean;
}) {
  const portalScope = usePortalScopeProps();
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger asChild>
        <button
          type="button"
          aria-label="List options"
          title="Options"
          className={cn(
            "flex shrink-0 items-center justify-center rounded text-foreground/70 outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring data-[state=open]:bg-accent data-[state=open]:text-foreground",
            compact ? "size-9" : "size-6",
          )}
        >
          <Icon name="SlidersHorizontal" className="size-3.5" />
        </button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          {...portalScope}
          align="end"
          sideOffset={4}
          collisionPadding={8}
          className="z-50 min-w-44 rounded-md bg-popover p-1 text-xs text-popover-foreground shadow-lg ring-1 ring-border"
        >
          <DropdownMenu.Label className="px-2 py-1 text-[11px] font-medium text-muted-foreground">
            Layout
          </DropdownMenu.Label>
          <DropdownMenu.RadioGroup
            value={layout}
            onValueChange={(value) => onLayout(value as Layout)}
          >
            {(["flat", "project"] as const).map((option) => (
              <DropdownMenu.RadioItem
                key={option}
                value={option}
                className="relative flex h-7 cursor-default select-none items-center rounded pr-2 pl-7 outline-none data-[highlighted]:bg-accent data-[highlighted]:text-foreground"
              >
                <DropdownMenu.ItemIndicator className="absolute left-2 flex items-center">
                  <Icon name="Check" className="size-3" />
                </DropdownMenu.ItemIndicator>
                {LAYOUT_LABELS[option]}
              </DropdownMenu.RadioItem>
            ))}
          </DropdownMenu.RadioGroup>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

/** Renames a project; set by the list, which owns the rename dialog. */
type OnRenameProject = (project: PluginSidebarProject) => void;

/**
 * Right-click (or long-press) on a project name: the project's own menu, in
 * place of the thread menu on the row around it.
 */
function ProjectContextMenu({
  project,
  onRename,
  children,
}: {
  project: PluginSidebarProject;
  onRename: OnRenameProject;
  children: ReactNode;
}) {
  const itemClass =
    "flex h-7 cursor-default select-none items-center gap-2 rounded px-2 outline-none data-[disabled]:opacity-50 data-[highlighted]:bg-accent data-[highlighted]:text-foreground";
  const portalScope = usePortalScopeProps();
  return (
    <ContextMenu.Root>
      <ContextMenu.Trigger
        asChild
        // The row's thread menu must not open as well.
        onContextMenu={(event) => event.stopPropagation()}
      >
        {children}
      </ContextMenu.Trigger>
      <ContextMenu.Portal>
        <ContextMenu.Content
          {...portalScope}
          collisionPadding={8}
          className="z-50 min-w-44 rounded-md bg-popover p-1 text-xs text-popover-foreground shadow-lg ring-1 ring-border"
        >
          <ContextMenu.Label className="truncate px-2 py-1 text-[11px] font-medium text-muted-foreground">
            {project.name}
          </ContextMenu.Label>
          <ContextMenu.Item
            disabled={project.isPersonal}
            onSelect={() => onRename(project)}
            className="flex h-7 cursor-default select-none items-center gap-2 rounded px-2 outline-none data-[disabled]:opacity-50 data-[highlighted]:bg-accent data-[highlighted]:text-foreground"
          >
            <Icon name="Edit" className="size-3" />
            {project.isPersonal ? "Personal can't be renamed" : "Rename project…"}
          </ContextMenu.Item>
          <ContextMenu.Item
            onSelect={() =>
              requestWorkstreamName({
                mode: "create",
                projectId: project.id,
                projectName: project.name,
                threadIds: [],
              })
            }
            className={itemClass}
          >
            <Icon name="FolderPlus" className="size-3" />
            New workstream…
          </ContextMenu.Item>
        </ContextMenu.Content>
      </ContextMenu.Portal>
    </ContextMenu.Root>
  );
}

/**
 * The flat layout's project before a session: its name in lowercase, muted
 * text and an angle bracket, like a breadcrumb into the thread. Clicking it
 * opens the thread and unfolds a folded row's sub-agents. Right-click for
 * the project's menu (Rename).
 */
function ProjectChip({
  project,
  expander,
  onRename,
}: {
  project: PluginSidebarProject;
  expander: Expander | null;
  onRename: OnRenameProject;
}) {
  return (
    <ProjectContextMenu project={project} onRename={onRename}>
      <span
        // Above the row's stretched link, so right-click reaches it; a plain
        // click opens the thread too.
        onClick={(event) => {
          if (expander && !expander.expanded) expander.onToggle();
          (event.currentTarget
            .closest("[data-sys0-row]")
            ?.querySelector("a[data-sys0-node]") as HTMLAnchorElement | null)
            ?.click();
        }}
        title={`${project.name} — right-click to rename`}
        className="relative z-10 mr-1.5 flex max-w-[40%] shrink-0 cursor-pointer items-center gap-0.5 text-[11px] font-medium lowercase leading-[18px] text-foreground/55"
      >
        <span className="truncate">{project.name}</span>
        <Icon name="ChevronRight" aria-hidden className="size-3 shrink-0" />
      </span>
    </ProjectContextMenu>
  );
}

/**
 * Renames a project through bb (the same `projects.update` Settings uses), so
 * every chip and header naming it follows.
 */
function RenameProjectDialog({
  project,
  onClose,
}: {
  project: PluginSidebarProject | null;
  onClose: () => void;
}) {
  const sdk = useSdk();
  const portalScope = usePortalScopeProps();
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    setName(project?.name ?? "");
    setError(null);
    setSaving(false);
  }, [project]);
  const trimmed = name.trim();
  const submit = async () => {
    if (!project || !trimmed || saving) return;
    if (trimmed === project.name) return onClose();
    setSaving(true);
    try {
      await sdk.projects.update({ projectId: project.id, name: trimmed });
      onClose();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Couldn't rename the project.");
      setSaving(false);
    }
  };
  return (
    <Dialog.Root open={project !== null} onOpenChange={(open) => !open && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay {...portalScope} className="fixed inset-0 z-50 bg-black/30" />
        <Dialog.Content
          {...portalScope}
          className="fixed top-1/3 left-1/2 z-50 w-80 -translate-x-1/2 rounded-lg bg-popover p-4 text-popover-foreground shadow-lg ring-1 ring-border"
        >
          <Dialog.Title className="text-sm font-medium">Rename project</Dialog.Title>
          <Dialog.Description className="mt-1 text-xs text-muted-foreground">
            Renames it everywhere in bb.
          </Dialog.Description>
          <form
            className="mt-3 flex flex-col gap-3"
            onSubmit={(event) => {
              event.preventDefault();
              void submit();
            }}
          >
            <input
              autoFocus
              value={name}
              onChange={(event) => setName(event.target.value)}
              onFocus={(event) => event.currentTarget.select()}
              aria-label="Project name"
              className="h-8 rounded-md bg-background px-2 text-sm outline-none ring-1 ring-border focus:ring-2 focus:ring-ring"
            />
            {error ? <p className="text-xs text-destructive">{error}</p> : null}
            <div className="flex justify-end gap-2">
              <Dialog.Close className="h-7 rounded-md px-3 text-xs hover:bg-accent">
                Cancel
              </Dialog.Close>
              <button
                type="submit"
                disabled={!trimmed || saving}
                className="h-7 rounded-md bg-primary px-3 text-xs text-primary-foreground disabled:opacity-50"
              >
                {saving ? "Renaming…" : "Rename"}
              </button>
            </div>
          </form>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

type Placement = "before" | "after";

/**
 * bb's project order (the sidebar's `projects`, which Settings → Projects
 * also reorders), with this list's moves shown before bb confirms them. A
 * move shows until the sidebar's projects change after bb accepts it, or
 * until bb rejects it.
 */
function useProjectOrder(projects: readonly PluginSidebarProject[]) {
  const sdk = useSdk();
  // Read when bb accepts a move, which is after the render that made it.
  const latest = useRef(projects);
  latest.current = projects;
  const [pending, setPending] = useState<{
    order: string[];
    /** The sidebar's projects when bb accepted the move; null until then. */
    acceptedOn: readonly PluginSidebarProject[] | null;
  } | null>(null);
  const ordered = useMemo(() => {
    if (!pending || (pending.acceptedOn && pending.acceptedOn !== projects)) {
      return projects;
    }
    // Projects the move did not know about (created since) go last.
    const rank = new Map(pending.order.map((id, i) => [id, i]));
    const rankOf = (project: PluginSidebarProject) =>
      rank.get(project.id) ?? rank.size;
    return [...projects].sort((a, b) => rankOf(a) - rankOf(b));
  }, [projects, pending]);
  const move = (projectId: string, targetId: string, placement: Placement) => {
    const moved = moveProject(ordered, projectId, targetId, placement);
    if (!moved) return;
    const mine = { order: moved.order, acceptedOn: null };
    setPending(mine);
    const settle = (accepted: boolean) =>
      setPending((current) =>
        current !== mine ? current : accepted ? { ...mine, acceptedOn: latest.current } : null,
      );
    sdk.projects
      .reorder({
        projectId,
        previousProjectId: moved.previousProjectId,
        nextProjectId: moved.nextProjectId,
      })
      .then(
        () => settle(true),
        () => settle(false),
      );
  };
  return { ordered, move };
}

/** The row's provider icon, after the title; the hover card names the provider. */
function AgentIcon({
  thread,
  provider,
  small,
}: {
  thread: PluginSidebarThread;
  provider: Provider | undefined;
  /** Nested rows' smaller type tier. */
  small: boolean;
}) {
  return (
    <ProviderIcon
      providerKind="agent"
      provider={provider ?? { id: thread.providerId }}
      fallback="Bot"
      aria-hidden
      className={cn("shrink-0 text-muted-foreground", small ? "size-3" : "size-3.5")}
    />
  );
}

/** The thread as bb's thread menus and actions address it. */
const actionTarget = (thread: PluginSidebarThread) => ({
  ...thread,
  environment: thread.environment?.id
    ? { id: thread.environment.id, path: thread.environment.path }
    : null,
});

// Row geometry. Every row is [indent][status slot][title] after the row's
// 4px padding. The slot (12px plus 6px to the title) is there only while the
// row has a status, so an idle row's title sits flush with the project name;
// on a row with children it doubles as the expand handle on hover, opening
// on an idle one. Each depth indents one step, the slot's full width, so a
// child's status sits under its parent's title.
//
// ROW_TYPE, on bb's type scale (text-sm is 13px, text-xs 12px, not
// Tailwind's defaults): sessions use 13px titles on 28px rows (40px on
// touch) with 12px times and a 14px provider icon; nested rows step
// everything down one notch together, 12px titles on 26px rows (37px on
// touch), 11px times and a 12px icon, so both tiers keep the same
// type-to-row ratio. Status marks, the slot and the indent stay fixed, so a
// child's status still sits under its parent's title. Deeper levels don't
// shrink further.
//
// INK: one lightness ladder, as alpha on the foreground so it holds in light
// and dark themes. Content is darkest and chrome lightest; every step keeps
// WCAG AA (4.5:1) on the sidebar in bb's light and dark themes (measured:
// 70% is 4.8:1 light, 5.3:1 dark):
//   100  session titles, and any row that is unread or open
//    80  nested titles
//    75  project names (section labels, with medium weight)
//    70  block titles (uppercase, tracked), and row times, which must not
//        outrank the titles they describe (the theme's muted foreground is
//        darker than 80% ink, so times use the ladder too)
const ROW_PAD = 4;
const STATUS_SLOT = 12;
const INDENT_STEP = 18;
const indentOf = (depth: number) => depth * INDENT_STEP;
/** A small dot for a rolled-up status; nothing when idle. */
function RollupDot({ glyph }: { glyph: StatusGlyph }) {
  if (glyph === "idle" || glyph === "draft") return null;
  return (
    <span
      aria-hidden
      className={cn(
        "size-1.5 shrink-0 rounded-full",
        glyph === "waiting"
          ? "animate-pulse bg-amber-500"
          : glyph === "error"
            ? "bg-destructive"
            : glyph === "running"
              ? "animate-pulse bg-muted-foreground"
              : "bg-primary",
      )}
    />
  );
}

/** The most sub-agent squares a row draws; the rest show as "+N". */
const MAX_AGENT_DOTS = 6;

/** Squares sort most urgent first, so the cap never hides one that needs you. */
const DOT_ORDER: readonly RailState[] = [
  "waiting",
  "error",
  "running",
  "delegating",
  "unread",
  "idle",
];

/** Each square's look per state; working ones pulse, delegating ones fainter. */
const DOT_CLASSES: Record<RailState, string> = {
  waiting: "animate-pulse bg-amber-500",
  error: "bg-destructive",
  running: "animate-pulse bg-yellow-400",
  delegating: "animate-pulse bg-yellow-400/50",
  unread: "bg-green-500",
  idle: "bg-foreground/20",
};

/**
 * What a collapsed node hides: a small square per sub-agent below it, most
 * urgent first, coloured by its status, so collapsing never hides work that
 * needs the user and shows how much is going on.
 */
function AgentDots({ agents }: { agents: readonly RailState[] }) {
  if (agents.length === 0) return null;
  const counts = new Map<RailState, number>();
  for (const state of agents) counts.set(state, (counts.get(state) ?? 0) + 1);
  const label = `${agents.length} ${agents.length === 1 ? "sub-agent" : "sub-agents"}: ${[
    ...counts,
  ]
    .map(([state, count]) => `${count} ${RAIL_LABELS[state].toLowerCase()}`)
    .join(", ")}`;
  const extra = agents.length - MAX_AGENT_DOTS;
  const shown = [...agents]
    .sort((a, b) => DOT_ORDER.indexOf(a) - DOT_ORDER.indexOf(b))
    .slice(0, MAX_AGENT_DOTS);
  return (
    <span
      role="img"
      aria-label={label}
      title={label}
      className="inline-flex shrink-0 items-center gap-[2px]"
    >
      {shown.map((state, i) => (
        <span key={i} className={cn("size-[5px] rounded-[1px]", DOT_CLASSES[state])} />
      ))}
      {extra > 0 ? (
        <span className="ml-0.5 text-[10px] leading-none tabular-nums text-muted-foreground">
          +{extra}
        </span>
      ) : null}
    </span>
  );
}

/** Every node below `node`, depth first in the tree's order. */
const descendantNodes = <T,>(node: TreeNode<T>): TreeNode<T>[] =>
  node.children.flatMap((child) => [child, ...descendantNodes(child)]);

/** A machine the project's threads run on, in a section header. */
function MachineChip({ name }: { name: string }) {
  return (
    <span
      title={`Runs on ${name}`}
      className="inline-flex min-w-0 items-center gap-1 rounded bg-muted px-1 text-[10px] font-normal leading-4 text-muted-foreground"
    >
      <Icon name="Laptop" aria-hidden className="size-2.5 shrink-0" />
      {/* Read as "<project> on <machine>" by screen readers. */}
      <span className="sr-only">on </span>
      <span className="truncate">{name}</span>
    </span>
  );
}

/**
 * The expand handle of a row with children, after the title where its
 * sub-agent squares sit: hovering or focusing the row swaps the squares (or,
 * expanded, an empty slot) for the chevron in the same place, so nothing
 * moves. Without hover (compact layout, touch screens) the squares and the
 * chevron show side by side. Its hit area reaches to the row's height.
 */
function ExpandHandle({
  thread,
  expander,
  compact,
}: {
  thread: PluginSidebarThread;
  expander: Expander;
  compact: boolean;
}) {
  // Without hover, both stay visible, side by side.
  const shown = compact ? "" : "[@media(hover:none)]:visible";
  return (
    <button
      type="button"
      aria-expanded={expander.expanded}
      aria-label={`${expander.expanded ? "Collapse" : "Expand"} threads under ${thread.displayTitle}`}
      onClick={expander.onToggle}
      className={cn(
        "relative z-10 grid shrink-0 items-center justify-items-center rounded text-muted-foreground outline-none before:absolute before:-inset-x-1 before:-inset-y-[7px] before:content-[''] hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring",
        compact
          ? "flex gap-0.5"
          : "[@media(hover:none)]:flex [@media(hover:none)]:gap-0.5",
      )}
    >
      {expander.expanded ? null : (
        <span
          className={cn(
            "flex [grid-area:1/1]",
            !compact &&
              "group-has-[:focus-visible]/row:invisible group-hover/row:invisible",
            shown,
          )}
        >
          <AgentDots agents={expander.agents} />
        </span>
      )}
      <Icon
        name="ChevronRight"
        className={cn(
          "size-3 transition-transform [grid-area:1/1]",
          !compact &&
            "invisible group-has-[:focus-visible]/row:visible group-hover/row:visible",
          shown,
          expander.expanded && "rotate-90",
        )}
      />
    </button>
  );
}

interface Expander {
  expanded: boolean;
  onToggle: () => void;
  /** Each sub-agent below the node, its own status, in the tree's order. */
  agents: RailState[];
}

interface AgentRowProps {
  node: TreeNode<PluginSidebarThread>;
  /** The id of the thread this row nests under in the tree; null at the top. */
  parentId: string | null;
  /** Undefined while the roster loads or for an unregistered provider id. */
  provider: Provider | undefined;
  /** Model, effort, fast mode, provider API, for the tooltip; null until options load. */
  meta: AgentDescription | null;
  /**
   * For the hover card only. Null until
   * usage loads, or when the provider reports no window.
   */
  context: ContextDescription | null;
  /** Set on a node with children. */
  expander: Expander | null;
  /** 0 for a session; each nested level adds one. */
  depth: number;
  /**
   * The flat layout's project, drawn as a chip at the row's start with the
   * status after it; null otherwise.
   */
  project: PluginSidebarProject | null;
  onRenameProject: OnRenameProject;
  isActive: boolean;
  now: number;
  /** bb's compact (mobile) layout: taller rows, actions only in the long-press menu. */
  compact: boolean;
  /** Closes the mobile drawer; called after the row opens its thread. */
  onNavigate: () => void;
}

function AgentRow({
  node,
  parentId,
  provider,
  meta,
  context,
  expander,
  depth,
  project,
  onRenameProject,
  isActive,
  now,
  compact,
  onNavigate,
}: AgentRowProps) {
  const { thread } = node;
  const navigate = useBbNavigate();
  const shortcut = useSidebarThreadShortcut(thread.id);
  const glyph = useStatusGlyph(thread);
  // A node with children shows, and sorts on, the newest activity below it;
  // the card names both times when they differ.
  const shownAt = expander ? node.latestAt : node.activityAt;
  const isFork = thread.originKind === "fork";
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
  const markClass = "size-3 shrink-0 text-muted-foreground";
  const nested = depth > 0;
  return (
    <ThreadActionsContextMenu thread={actionTarget(thread)}>
      <div
        ref={rowRef}
        data-sys0-row=""
        // A margin, not padding: the row's hover and selection pill starts
        // at its own level, right of every ancestor's guide.
        style={{ marginLeft: indentOf(depth) }}
        className={cn(
          // A named group: bb's sidebar container is itself a `.group`, so
          // plain group-hover would light every row at once.
          "group/row relative flex items-center rounded-md pl-1 pr-1 hover:bg-accent hover:text-foreground",
          // Two type tiers (see ROW_TYPE) and INK: sessions, and everything
          // nested; unread and open rows come up to full ink.
          // bb's scale: text-sm is 13px, text-xs 12px.
          nested ? "text-xs text-foreground/80" : "text-sm text-foreground",
          // Unread: Inter's semibold (600) at full ink, against regular
          // (400) for read rows, so it reads at a glance without colour.
          thread.isUnread && "font-semibold text-foreground",
          // Open: a fill clearly darker than hover's, held on hover, with a
          // hairline edge, so the open row stands out in light and dark.
          isActive &&
            "bg-foreground/10 font-medium text-foreground ring-1 ring-inset ring-foreground/15 hover:bg-foreground/10",
          // Long-press opens the menu; keep the browser's own callout and
          // text selection out of the way.
          compact &&
            "select-none [-webkit-touch-callout:none] [-webkit-tap-highlight-color:transparent]",
        )}
      >
        {/* Flat layout: the chip leads, so every session's chip starts at the
            same edge and the status sits between it and the title. */}
        {project ? (
          <ProjectChip
            project={project}
            expander={expander}
            onRename={onRenameProject}
          />
        ) : null}
        <Tooltip onOpenChange={placeCard}>
          <TooltipTrigger asChild>
            <a
              ref={linkRef}
              href={thread.href}
              onClick={onClick}
              aria-current={isActive ? "page" : undefined}
              aria-label={
                project
                  ? `${project.name}: ${thread.displayTitle}`
                  : thread.displayTitle
              }
              aria-keyshortcuts={shortcut?.ariaKeyshortcuts}
              // bb's thread shortcuts (numbered jumps, next, previous) find
              // rows by these attributes.
              data-sidebar-thread-shortcut-target=""
              data-sidebar-thread-id={thread.id}
              // The list's arrow-key navigation reads the tree from these.
              data-sys0-node={thread.id}
              data-sys0-parent={parentId ?? ""}
              data-sys0-expanded={
                expander ? String(expander.expanded) : undefined
              }
              className={cn(
                // Status to title (the slot's mr-1.5) and title to the marks
                // after it (gap-1.5) are the same 6px on every row.
                "flex min-w-0 flex-1 items-center gap-1.5 outline-none",
                // A stretched link: its ::after covers the whole row, so the
                // time and the row's padding open the thread too, and the
                // controls drawn over it (z-10) keep their own clicks.
                "after:absolute after:inset-0 after:rounded-md after:content-[''] focus-visible:after:ring-2 focus-visible:after:ring-ring",
                // Each tier keeps its type-to-row ratio (see ROW_TYPE).
                compact
                  ? nested
                    ? "h-[37px]"
                    : "h-10"
                  : nested
                    ? "h-[26px]"
                    : "h-7",
              )}
            >
              {node.detached ? (
                <Icon
                  name="CornerDownRight"
                  aria-label="Parent archived or hidden"
                  className={markClass}
                />
              ) : null}
              <RowTitle thread={thread} glyph={glyph} />
            </a>
          </TooltipTrigger>
          <AgentTooltip
            thread={thread}
            provider={provider}
            meta={meta}
            context={context}
            activityAt={node.activityAt}
            latestAt={expander ? node.latestAt : null}
            detached={node.detached}
            sideOffset={cardOffset}
          />
        </Tooltip>
        {/* After the link, under its stretched ::after, so they open the
            thread too; the expand handle sits above it (z-10). */}
        <span className="ml-1.5 flex shrink-0 items-center gap-1.5">
          {expander ? (
            <ExpandHandle
              thread={thread}
              expander={expander}
              compact={compact}
            />
          ) : null}
          {thread.isPinned ? (
            <Icon name="Pin" aria-label="Pinned" className={markClass} />
          ) : null}
          {isFork ? (
            <Icon name="Fork" aria-label="Fork" className={markClass} />
          ) : null}
          {/* The status lives in the rail; an unsent draft is the user's
              own, so it keeps a mark on the row. */}
          {glyph === "draft" ? (
            <Icon name="Edit" aria-label="Unsent draft" className={markClass} />
          ) : null}
          <AgentIcon thread={thread} provider={provider} small={nested} />
        </span>
        {shortcut ? (
          <kbd className="ml-2 shrink-0 rounded border border-border px-1 text-[10px] font-normal leading-4 text-muted-foreground">
            {shortcut.label}
          </kbd>
        ) : (
          <time
            dateTime={new Date(shownAt).toISOString()}
            className={cn(
              "ml-2 w-7 shrink-0 text-right font-normal tabular-nums text-foreground/70",
              nested ? "text-[11px]" : "text-xs",
            )}
          >
            {formatAge(shownAt, now)}
          </time>
        )}
        {compact ? null : (
          // Drawn over the row's right end on hover or keyboard focus, so
          // the hidden buttons take no width from the title.
          <span className="invisible absolute inset-y-0 right-1 z-10 flex items-center gap-0.5 rounded-md bg-accent pl-1 group-focus-within/row:visible group-hover/row:visible">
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
 * row leaves out (model, effort, fast mode, provider API, context, origin,
 * last activity, and the newest activity below a parent) as a label column
 * beside a value column. Radix mounts it only
 * while open, so the draft lookup runs for one row at a time. Lines whose
 * data has not loaded are left out.
 */
function AgentTooltip({
  thread,
  provider,
  meta,
  context,
  activityAt,
  latestAt,
  detached,
  sideOffset,
}: {
  thread: PluginSidebarThread;
  provider: Provider | undefined;
  meta: AgentDescription | null;
  context: ContextDescription | null;
  /** The thread's own latest activity. */
  activityAt: number;
  /** The newest activity below the thread; null on a leaf. */
  latestAt: number | null;
  /** The thread's parent is archived or hidden. */
  detached: boolean;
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
        <StatusLine thread={thread} />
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
            <span className="tabular-nums">{context.percent}</span>
            <span className="truncate text-muted-foreground tabular-nums">
              {context.tokens}
            </span>
          </TooltipLine>
        ) : null}
        {thread.originKind === "fork" ? (
          <TooltipLine label="Origin">Forked from another thread</TooltipLine>
        ) : null}
        {detached ? (
          <TooltipLine label="Parent">Archived or hidden</TooltipLine>
        ) : null}
        <TooltipLine label="Active">
          <span className="tabular-nums">
            {ACTIVITY_FORMAT.format(activityAt)}
          </span>
        </TooltipLine>
        {latestAt !== null && latestAt - activityAt >= 60_000 ? (
          <TooltipLine label="Below">
            <span className="tabular-nums">
              {ACTIVITY_FORMAT.format(latestAt)}
            </span>
          </TooltipLine>
        ) : null}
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

/**
 * The card's status in words beside the row's status glyph; shimmering while
 * running, as the row's title does.
 */
function StatusLine({ thread }: { thread: PluginSidebarThread }) {
  const glyph = useStatusGlyph(thread);
  const label = STATUS_LABELS[glyph];
  return (
    <p className="flex items-center gap-1.5 text-muted-foreground">
      {glyph === "idle" ? null : (
        <StatusIndicator thread={thread} glyph={glyph} />
      )}
      {glyph === "running" ? <TextShimmer>{label}</TextShimmer> : label}
    </p>
  );
}

/**
 * Opens bb's New thread screen with the project selected, and its machine
 * when all of the project's listed threads run on one. Hover-only like the
 * row actions; always shown in the compact layout, where nothing hovers.
 */
function NewSessionButton({
  group,
  compact,
  onNavigate,
}: {
  group: TreeProjectGroup<PluginSidebarThread, PluginSidebarProject>;
  compact: boolean;
  onNavigate: () => void;
}) {
  const navigate = useBbNavigate();
  const hostIds = new Set(
    group.sessions.flatMap((session) =>
      subtreeThreads(session).flatMap((thread) =>
        thread.host ? [thread.host.id] : [],
      ),
    ),
  );
  const [hostId] = hostIds.size === 1 ? hostIds : [];
  return (
    <button
      type="button"
      aria-label={`New session in ${group.project.name}`}
      title="New session"
      onClick={() => {
        navigate.toCompose({
          projectId: group.project.id,
          focusPrompt: true,
          ...(hostId ? { hostId } : {}),
        });
        onNavigate();
      }}
      className={cn(
        "flex size-5 shrink-0 items-center justify-center rounded hover:bg-accent hover:text-foreground",
        !compact &&
          "invisible group-focus-within/project:visible group-hover/project:visible",
      )}
    >
      <Icon name="Plus" className="size-3" />
    </button>
  );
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
      <Icon name={action.icon ?? "Archive"} className="size-3" />
    </button>
  );
}

type Block = "focus" | "active" | "all";

/** The collapse key of a project section in a block. */
const projectKey = (block: Block, projectId: string) =>
  block === "all" ? `project:${projectId}` : `${block}-project:${projectId}`;
const nodeKey = (threadId: string) => `session:${threadId}`;
const blockKey = (block: Block) => `block:${block}`;
/** A workstream folds the same wherever it shows. */
const workstreamKey = (id: string) => `workstream:${id}`;

const BLOCK_LABELS: Record<Block, string> = { focus: "Focus", active: "Active", all: "All" };

/** What is being dragged: a session's row or a workstream's header. */
type DragItem =
  | { kind: "session"; threadId: string; projectId: string; focused: boolean }
  | { kind: "workstream"; id: string; projectId: string; focused: boolean };

/**
 * Where it would land. `anchor` is the row or header under the pointer and
 * `placement` its half; a null anchor is the top of that list.
 */
type DropTarget =
  | { kind: "focus"; anchor: FocusKey | null; placement: Placement }
  | { kind: "ws"; id: string; anchor: string | null; placement: Placement }
  | { kind: "wsOrder"; anchor: string; placement: Placement }
  | { kind: "loose"; projectId: string; block: Block }
  | { kind: "unfocus"; block: Block };

const sameTarget = (a: DropTarget | null, b: DropTarget) =>
  JSON.stringify(a) === JSON.stringify(b);

/** Where a session's row sits, which decides what dropping on it means. */
type RowPlace =
  | { kind: "focus"; key: FocusKey }
  | { kind: "ws"; id: string }
  | { kind: "loose"; block: Block };

const placementOf = (event: DragEvent<HTMLElement>): Placement => {
  const rect = event.currentTarget.getBoundingClientRect();
  return event.clientY < rect.top + rect.height / 2 ? "before" : "after";
};
const ACTIVE_WINDOW_HOURS = ACTIVE_WINDOW_MS / 3_600_000;

/**
 * Arrow keys on a focused row, as in a file tree: up and down move between
 * visible rows; right expands a collapsed row or moves into its first child;
 * left collapses an expanded row or moves to its parent.
 */
function onTreeKeyDown(
  event: KeyboardEvent<HTMLElement>,
  toggle: (key: string) => void,
) {
  const row = (event.target as HTMLElement).closest<HTMLAnchorElement>(
    "a[data-sys0-node]",
  );
  if (!row || event.altKey || event.ctrlKey || event.metaKey) return;
  const rows = Array.from(
    event.currentTarget.querySelectorAll<HTMLAnchorElement>("a[data-sys0-node]"),
  );
  const at = rows.indexOf(row);
  const id = row.dataset.sys0Node!;
  const expanded = row.dataset.sys0Expanded;
  let next: HTMLAnchorElement | undefined;
  switch (event.key) {
    case "ArrowDown":
      next = rows[at + 1];
      break;
    case "ArrowUp":
      next = rows[at - 1];
      break;
    case "ArrowRight":
      if (expanded === "false") toggle(nodeKey(id));
      else if (expanded === "true") next = rows[at + 1];
      break;
    case "ArrowLeft":
      if (expanded === "true") toggle(nodeKey(id));
      else if (row.dataset.sys0Parent) {
        next = rows.find(
          (candidate) => candidate.dataset.sys0Node === row.dataset.sys0Parent,
        );
      }
      break;
    default:
      return;
  }
  event.preventDefault();
  next?.focus();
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
  const { collapsed, toggle, expand } = useCollapsed();
  const { layout, setLayout } = useLayout();
  const [renaming, setRenaming] = useState<PluginSidebarProject | null>(null);
  const { ordered: orderedProjects, move } = useProjectOrder(projects);
  // The project header being dragged, and where it would land.
  const [dragged, setDragged] = useState<string | null>(null);
  const [drop, setDrop] = useState<{
    block: Block;
    targetId: string;
    placement: Placement;
  } | null>(null);
  const now = useNow();
  const tree = useMemo(
    () => buildTree(threads, orderedProjects, now),
    [threads, orderedProjects, now],
  );
  // The user's workstreams, Focus and order, from the plugin's server.
  const layoutState = useLayoutDoc();
  const { doc, apply, ready: layoutReady } = layoutState;
  useListMounted();
  const placed = useMemo(
    () => placeLayout(tree, orderedProjects, doc),
    [tree, orderedProjects, doc],
  );
  for (const project of projects) projectNames.set(project.id, project.name);
  // A session or workstream being dragged, and where it would land.
  const [dragItem, setDragItem] = useState<DragItem | null>(null);
  const [target, setTarget] = useState<DropTarget | null>(null);
  // Opening a thread expands its block, project and every collapsed thread
  // above it, once per thread opened, so the open row is always in view; the
  // user can collapse them again afterwards.
  // The open thread's session stays above the read line while it is open, so
  // opening an unread session (which marks it read) doesn't move it out from
  // under the pointer; it settles once another thread opens.
  const held = useRef<{ active: string | null; rootId: string | null }>({
    active: null,
    rootId: null,
  });
  if (held.current.active !== (activeThreadId ?? null)) {
    const rootId = activeThreadId
      ? (ancestorIds(threads, activeThreadId).at(-1) ?? activeThreadId)
      : null;
    const root = [...tree.active, ...tree.all]
      .flatMap((group) => group.sessions)
      .find((session) => session.thread.id === rootId);
    held.current = {
      active: activeThreadId ?? null,
      rootId: root && isUnreadSession(root) ? root.thread.id : null,
    };
  }
  const heldUnread = new Set(held.current.rootId ? [held.current.rootId] : []);
  const revealed = useRef<string | null>(null);
  useEffect(() => {
    // Wait for the layout too: where the thread sits depends on it.
    if (!layoutReady || !activeThreadId || revealed.current === activeThreadId) return;
    const thread = threads.find((t) => t.id === activeThreadId && !t.isHidden);
    if (!thread) return;
    revealed.current = activeThreadId;
    const ancestors = ancestorIds(threads, activeThreadId);
    const rootId = ancestors.at(-1) ?? activeThreadId;
    const has = (list: readonly TreeNode<PluginSidebarThread>[]) =>
      list.some((session) => session.thread.id === rootId);
    const keys: string[] = [];
    const focused = placed.focus.find((item) =>
      item.kind === "session" ? has([item.session]) : has(item.group.sessions),
    );
    if (focused) {
      keys.push(blockKey("focus"));
      if (focused.kind === "workstream") {
        keys.push(workstreamKey(focused.group.workstream.id));
      }
    } else {
      for (const block of ["active", "all"] as const) {
        const group = placed[block].find(
          (g) => has(g.sessions) || g.workstreams.some((w) => has(w.sessions)),
        );
        if (!group) continue;
        keys.push(blockKey(block), projectKey(block, group.project.id));
        const w = group.workstreams.find((x) => has(x.sessions));
        if (w) keys.push(workstreamKey(w.workstream.id));
        break;
      }
    }
    expand([...keys, ...ancestors.map(nodeKey)]);
  });

  if (status !== "ready" || !layoutReady) {
    return (
      <p role="status" className="p-3 text-sm text-muted-foreground">
        {status === "error" ? "Couldn't load threads." : "Loading threads…"}
      </p>
    );
  }

  const endDrag = () => {
    setDragged(null);
    setDrop(null);
  };

  // ---- Dragging sessions and workstreams (projects drag on their own, above).
  const endItemDrag = () => {
    setDragItem(null);
    setTarget(null);
  };
  const focusKeyOf = (item: DragItem): FocusKey =>
    item.kind === "session" ? threadKey(item.threadId) : wsKey(item.id);
  const workstreamById = (id: string) => doc.workstreams.find((w) => w.id === id);
  const validFor = (t: DropTarget, item: DragItem): boolean => {
    switch (t.kind) {
      case "focus":
        return t.anchor !== focusKeyOf(item);
      case "ws":
        return (
          item.kind === "session" &&
          workstreamById(t.id)?.projectId === item.projectId &&
          t.anchor !== item.threadId
        );
      case "wsOrder":
        return (
          item.kind === "workstream" &&
          workstreamById(t.anchor)?.projectId === item.projectId &&
          t.anchor !== item.id
        );
      case "loose":
        return (
          item.kind === "session" &&
          item.projectId === t.projectId &&
          (item.focused || doc.members[item.threadId] !== undefined)
        );
      case "unfocus":
        return item.focused || (item.kind === "session" && doc.members[item.threadId] !== undefined);
    }
  };
  /** Accepts the drag over this element when `t` is a valid landing. */
  const offer = (event: DragEvent<HTMLElement>, t: DropTarget) => {
    if (!dragItem || !validFor(t, dragItem)) return;
    event.preventDefault();
    event.stopPropagation();
    event.dataTransfer.dropEffect = "move";
    setTarget((current) => (sameTarget(current, t) ? current : t));
  };
  /** The id after `anchor` in `list` once `skip` is taken out; null at the end. */
  const after = <K,>(list: readonly K[], anchor: K, skip: K): K | null => {
    const rest = list.filter((k) => k !== skip);
    const at = rest.indexOf(anchor);
    return at < 0 ? null : (rest[at + 1] ?? null);
  };
  const dropOps = (t: DropTarget, item: DragItem): ClientOp[] => {
    const key = focusKeyOf(item);
    const unfocus: ClientOp[] = item.focused ? [{ op: "focusRemove", key }] : [];
    switch (t.kind) {
      case "focus": {
        const keys = placed.focus.map((f) => f.key);
        const before =
          t.anchor === null
            ? (keys.find((k) => k !== key) ?? null)
            : t.placement === "before"
              ? t.anchor
              : after(keys, t.anchor, key);
        return [{ op: "focusAdd", key, before }];
      }
      case "ws": {
        if (item.kind !== "session") return [];
        const ids = [...placed.focus.flatMap((f) => (f.kind === "workstream" ? [f.group] : [])),
          ...placed.active.flatMap((g) => g.workstreams),
          ...placed.all.flatMap((g) => g.workstreams)]
          .find((g) => g.workstream.id === t.id)
          ?.sessions.map((session) => session.thread.id) ?? [];
        const before =
          t.anchor === null
            ? (ids.find((id) => id !== item.threadId) ?? null)
            : t.placement === "before"
              ? t.anchor
              : after(ids, t.anchor, item.threadId);
        return [...unfocus, { op: "assign", threadId: item.threadId, workstreamId: t.id, before }];
      }
      case "wsOrder": {
        if (item.kind !== "workstream") return [];
        const ids = doc.workstreams
          .filter((w) => w.projectId === item.projectId && w.archivedAt === null)
          .map((w) => w.id);
        const before = t.placement === "before" ? t.anchor : after(ids, t.anchor, item.id);
        return [...unfocus, { op: "moveWorkstream", id: item.id, before }];
      }
      case "loose":
        return item.kind !== "session"
          ? []
          : [
              ...unfocus,
              ...(doc.members[item.threadId] !== undefined
                ? [{ op: "assign", threadId: item.threadId, workstreamId: null } as const]
                : []),
            ];
      case "unfocus":
        // Back to Active/All: out of Focus, and out of its workstream.
        return [
          ...unfocus,
          ...(item.kind === "session" && doc.members[item.threadId] !== undefined
            ? [{ op: "assign", threadId: item.threadId, workstreamId: null } as const]
            : []),
        ];
    }
  };
  const onItemDrop = (event: DragEvent<HTMLElement>) => {
    if (!dragItem) return;
    event.preventDefault();
    event.stopPropagation();
    if (target && validFor(target, dragItem)) void apply(...dropOps(target, dragItem));
    endItemDrag();
  };
  /** The drop line, centred on the edge of the row or header it would land against. */
  const dropLine = (placement: Placement) => (
    <span
      aria-hidden
      className={cn(
        "pointer-events-none absolute inset-x-1 z-30 h-0.5 rounded-full bg-primary",
        placement === "before" ? "-top-px" : "-bottom-px",
      )}
    />
  );
  // A dragged header lands before a section when dropped on its top half,
  // after it on the bottom half. The personal project stays where bb puts
  // it, so it neither moves nor takes drops.
  const onSectionDragOver = (
    event: DragEvent<HTMLElement>,
    block: Block,
    target: PluginSidebarProject,
  ) => {
    if (dragged === null || target.isPersonal) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "move";
    const rect = event.currentTarget.getBoundingClientRect();
    const placement: Placement =
      event.clientY < rect.top + rect.height / 2 ? "before" : "after";
    const moves = moveProject(orderedProjects, dragged, target.id, placement);
    setDrop((current) =>
      !moves
        ? null
        : current?.block === block &&
            current.targetId === target.id &&
            current.placement === placement
          ? current
          : { block, targetId: target.id, placement },
    );
  };

  const renderNode = (
    node: TreeNode<PluginSidebarThread>,
    depth: number,
    parentId: string | null,
    project: PluginSidebarProject | null = null,
    sessionStrength: number | null = null,
    place: RowPlace | null = null,
  ): ReactNode => {
    const strength = sessionStrength ?? railStrength(node.latestAt, now);
    const { thread } = node;
    const key = nodeKey(thread.id);
    const hasChildren = node.children.length > 0;
    const expanded = hasChildren && !collapsed.has(key);
    // A session's row drags it into a workstream, Focus, or back out; the
    // drop lands above or below the row under the pointer.
    const rowTarget = (event: DragEvent<HTMLElement>): DropTarget | null => {
      if (!place) return null;
      const placement = placementOf(event);
      switch (place.kind) {
        case "focus":
          return { kind: "focus", anchor: place.key, placement };
        case "ws":
          return { kind: "ws", id: place.id, anchor: thread.id, placement };
        case "loose":
          return { kind: "loose", projectId: thread.projectId, block: place.block };
      }
    };
    const lineHere =
      target &&
      ((target.kind === "focus" && place?.kind === "focus" && target.anchor === place.key) ||
        (target.kind === "ws" && place?.kind === "ws" && target.id === place.id &&
          target.anchor === thread.id))
        ? target.placement
        : null;
    const drags =
      place !== null
        ? {
            onDragStart: (event: DragEvent<HTMLElement>) => {
              // Only the session's own row, not a sub-agent's inside it.
              const row = (event.target as HTMLElement).closest?.("li[role=treeitem]");
              if (row !== event.currentTarget) return;
              event.dataTransfer.effectAllowed = "all";
              setDragItem({
                kind: "session",
                threadId: thread.id,
                projectId: thread.projectId,
                focused: place.kind === "focus",
              });
            },
            onDragEnd: endItemDrag,
            onDragOver: (event: DragEvent<HTMLElement>) => {
              const t = rowTarget(event);
              if (t) offer(event, t);
            },
            onDrop: onItemDrop,
          }
        : {};
    return (
      <li
        key={thread.id}
        {...drags}
        // SPACE: an open session with children ends with a gap, so each
        // session's group reads as one block (see the spacing ladder below).
        className={cn(
          depth === 0 && "relative",
          depth === 0 && expanded && "pb-1.5 last:pb-0",
          dragItem?.kind === "session" && dragItem.threadId === thread.id && "opacity-50",
        )}
        role="treeitem"
        aria-level={depth + 1}
        aria-expanded={hasChildren ? expanded : undefined}
        aria-selected={thread.id === activeThreadId}
      >
        {depth === 0 ? <SessionTrace strength={strength} /> : null}
        {lineHere ? dropLine(lineHere) : null}
        {/* The row's state and depth, read by its session's trace. */}
        <div data-sys0-trace={railState(node)} data-sys0-depth={depth}>
          <span role="img" aria-label={RAIL_LABELS[railState(node)]} />
          <AgentRow
            node={node}
            parentId={parentId}
            provider={providerById.get(thread.providerId)}
            meta={metaOf(thread)}
            context={contextOf(thread)}
            expander={
              hasChildren
                ? {
                    expanded,
                    onToggle: () => toggle(key),
                    agents: expanded
                      ? []
                      : descendantNodes(node).map((child) =>
                          railState({ ...child, children: [] }),
                        ),
                  }
                : null
            }
            depth={depth}
            project={project}
            onRenameProject={setRenaming}
            isActive={thread.id === activeThreadId}
            now={now}
            compact={compact}
            onNavigate={onNavigate}
          />
        </div>
        {expanded ? (
          <ul role="group">
            {node.children.map((child) =>
              renderNode(child, depth + 1, thread.id, null, strength),
            )}
          </ul>
        ) : null}
      </li>
    );
  };

  /**
   * A list's sessions with unread ones first, then the read ones. With
   * `headings`, they first go under time headings (Pinned, Today, Yesterday,
   * This week, Older), unread first under each.
   */
  function renderSessions<S>(
    items: readonly S[],
    sessionOf: (item: S) => TreeNode<PluginSidebarThread>,
    render: (item: S) => ReactNode,
    headings = false,
  ): ReactNode {
    const unreadFirst = (list: readonly S[]) => {
      const { unread, read } = splitByRead(list, sessionOf, heldUnread);
      return [...unread, ...read].map(render);
    };
    if (!headings) return unreadFirst(items);
    return bucketSessions(items, sessionOf, now).map(({ bucket, items: list }) => (
      <li key={`bucket:${bucket}`} role="none" className="mb-2 last:mb-0">
        <span
          role="heading"
          aria-level={3}
          className="flex h-6 items-center px-1 text-[11px] font-medium text-foreground/60"
        >
          {AGE_BUCKET_LABELS[bucket]}
        </span>
        <ul role="group">{unreadFirst(list)}</ul>
      </li>
    ));
  }

  type Placed = PlacedProjectGroup<PluginSidebarThread, PluginSidebarProject>;
  type Group = WorkstreamGroup<PluginSidebarThread>;
  const sessionsOf = (group: Placed) => [
    ...group.workstreams.flatMap((w) => w.sessions),
    ...group.sessions,
  ];
  const focusedWorkstreams = new Set(
    placed.focus.flatMap((item) => (item.kind === "workstream" ? [item.group.workstream.id] : [])),
  );

  /** Asks to archive a workstream with every session in it, sub-agents included. */
  const archiveWorkstream = (w: Group["workstream"]) => {
    // Every session the tree shows as a member, detached ones included,
    // wherever it sits now (in the workstream, or focused on its own).
    const members = [...tree.active, ...tree.all]
      .flatMap((group) => group.sessions)
      .filter(
        (session) =>
          session.thread.projectId === w.projectId && doc.members[session.thread.id] === w.id,
      );
    requestArchiveWorkstream({
      workstream: w,
      threadIds: members.map((session) => session.thread.id),
      threadCount: members.flatMap(subtreeThreads).length,
    });
  };

  /** The style of the list's own sub-headings (time buckets, workstreams). */
  const subheading = "flex h-6 items-center px-1 text-[11px] font-medium text-foreground/60";

  /**
   * A workstream: a sub-heading like the time buckets', then its sessions in
   * the user's order. The heading drags the workstream, takes dropped
   * sessions (to its top), and right-clicks for its menu. `where` says which
   * list it sits in; outside its project's section it names the project.
   */
  const renderWorkstream = (
    group: Group,
    project: PluginSidebarProject,
    where: Block,
    showProject: boolean,
  ) => {
    const w = group.workstream;
    const key = workstreamKey(w.id);
    const expanded = !collapsed.has(key);
    const focused = where === "focus";
    const headerTarget = (event: DragEvent<HTMLElement>): DropTarget | null => {
      if (!dragItem) return null;
      if (dragItem.kind === "session") {
        return { kind: "ws", id: w.id, anchor: null, placement: "before" };
      }
      const placement = placementOf(event);
      return focused
        ? { kind: "focus", anchor: wsKey(w.id), placement }
        : { kind: "wsOrder", anchor: w.id, placement };
    };
    const into = target?.kind === "ws" && target.id === w.id && target.anchor === null;
    const line =
      target &&
      ((focused && target.kind === "focus" && target.anchor === wsKey(w.id)) ||
        (!focused && target.kind === "wsOrder" && target.anchor === w.id))
        ? target.placement
        : null;
    return (
      <li
        key={`ws:${w.id}`}
        role="none"
        className={cn(
          "relative my-2 first:mt-0 last:mb-0",
          dragItem?.kind === "workstream" && dragItem.id === w.id && "opacity-50",
        )}
      >
        {line ? dropLine(line) : null}
        <WorkstreamContextMenu
          workstream={w}
          focused={focusedWorkstreams.has(w.id)}
          layout={layoutState}
          onArchive={() => archiveWorkstream(w)}
        >
          <div
            role="heading"
            aria-level={4}
            draggable
            onDragStart={(event) => {
              event.stopPropagation();
              event.dataTransfer.effectAllowed = "move";
              // Firefox starts a drag only with data set.
              event.dataTransfer.setData("text/plain", w.name);
              setDragItem({ kind: "workstream", id: w.id, projectId: w.projectId, focused });
            }}
            onDragEnd={endItemDrag}
            onDragOver={(event) => {
              const t = headerTarget(event);
              if (t) offer(event, t);
            }}
            onDrop={onItemDrop}
            className={cn(subheading, "group/ws rounded", into && "bg-accent")}
          >
            <button
              type="button"
              aria-expanded={expanded}
              onClick={() => toggle(key)}
              className="flex h-full min-w-0 flex-1 items-center gap-1.5 text-left hover:text-foreground/90"
            >
              <span className="min-w-0 truncate">{w.name}</span>
              <Icon
                name="ChevronRight"
                aria-hidden
                className={cn(
                  "size-3 shrink-0 opacity-0 transition group-hover/ws:opacity-70 group-focus-within/ws:opacity-70",
                  expanded && "rotate-90",
                  // Folded, it would otherwise read as an empty workstream.
                  !expanded && "opacity-50",
                  compact && "opacity-50",
                )}
              />
              {expanded ? null : (
                <RollupDot glyph={rollupGlyph(group.sessions.flatMap(subtreeThreads))} />
              )}
              {showProject ? (
                <span className="ml-auto min-w-0 shrink truncate pl-2 font-normal text-foreground/45">
                  {project.name}
                </span>
              ) : null}
            </button>
          </div>
        </WorkstreamContextMenu>
        {expanded ? (
          group.sessions.length > 0 ? (
            <ul role="group">
              {group.sessions.map((session) =>
                // The heading already names the project.
                renderNode(session, 0, null, null, null, {
                  kind: "ws",
                  id: w.id,
                }),
              )}
            </ul>
          ) : (
            <p className="px-1 text-xs text-muted-foreground">Drag sessions here.</p>
          )
        ) : null}
      </li>
    );
  };

  /** A project's sessions outside any workstream; under a heading once it has workstreams. */
  const renderLoose = (block: Block, group: Placed) => {
    const rows = renderSessions(group.sessions, (session) => session, (session) =>
      renderNode(session, 0, null, null, null, { kind: "loose", block }),
    );
    if (group.workstreams.length === 0) return rows;
    if (group.sessions.length === 0) return null;
    return (
      <li key="loose" role="none" className="my-2 first:mt-0 last:mb-0">
        <span role="heading" aria-level={4} className={subheading}>
          Other sessions
        </span>
        <ul role="group">{rows}</ul>
      </li>
    );
  };

  const renderGroup = (block: Block, group: Placed) => {
    const key = projectKey(block, group.project.id);
    const expanded = !collapsed.has(key);
    const isDropTarget =
      drop?.block === block && drop.targetId === group.project.id;
    const looseTarget: DropTarget = { kind: "loose", projectId: group.project.id, block };
    return (
      <section
        key={group.project.id}
        aria-label={group.project.name}
        className={cn(
          // SPACE ladder: rows 0, after a session group 6px, between
          // projects 12px, between blocks 16px.
          "relative mb-3 last:mb-0",
          dragged === group.project.id && "opacity-50",
        )}
        onDragOver={(event) => onSectionDragOver(event, block, group.project)}
        onDrop={(event) => {
          event.preventDefault();
          if (dragged !== null && isDropTarget) {
            move(dragged, drop.targetId, drop.placement);
          }
          endDrag();
        }}
      >
        {isDropTarget ? (
          // Centred in the 12px gap between sections.
          <span
            aria-hidden
            className={cn(
              "pointer-events-none absolute inset-x-1 h-0.5 rounded-full bg-primary",
              drop.placement === "before" ? "-top-[7px]" : "-bottom-[7px]",
            )}
          />
        ) : null}
        {/* A section header, not a tree row: the name starts at the
            sessions' left edge and the collapse chevron follows it. The
            header drags the section to reorder projects, and takes a
            dropped session out of its workstream or Focus. */}
        <ProjectContextMenu project={group.project} onRename={setRenaming}>
        <h3
          draggable={!group.project.isPersonal}
          onDragStart={(event) => {
            event.dataTransfer.effectAllowed = "move";
            // Firefox starts a drag only with data set.
            event.dataTransfer.setData("text/plain", group.project.name);
            setDragged(group.project.id);
          }}
          onDragEnd={endDrag}
          onDragOver={(event) => offer(event, looseTarget)}
          onDrop={(event) => (dragItem ? onItemDrop(event) : undefined)}
          className={cn(
            "group/project flex items-center rounded text-xs font-medium text-foreground/75",
            sameTarget(target, looseTarget) && "bg-accent",
          )}
        >
          <button
            type="button"
            // Named by its content (the project name), so the heading reads
            // as the project; aria-expanded carries the toggle state.
            aria-expanded={expanded}
            onClick={() => toggle(key)}
            className={cn(
              "flex min-w-0 flex-1 items-center gap-1.5 rounded px-1 text-left hover:text-foreground/90",
              compact ? "h-9" : "h-6",
            )}
          >
            <span className="min-w-0 truncate">{group.project.name}</span>
            <Icon
              name="ChevronRight"
              aria-hidden
              className={cn(
                "size-3 shrink-0 opacity-0 transition group-hover/project:opacity-70 group-focus-within/project:opacity-70",
                expanded && "rotate-90",
                compact && "opacity-50",
              )}
            />
            {expanded ? null : (
              <RollupDot glyph={rollupGlyph(sessionsOf(group).flatMap(subtreeThreads))} />
            )}
            {/* The machines the project's threads run on, as their own
                element at the header's end rather than text after the name. */}
            {group.machines.length > 0 ? (
              <span className="ml-auto flex min-w-0 shrink items-center gap-1 pl-1">
                {group.machines.map((machine) => (
                  <MachineChip key={machine} name={machine} />
                ))}
              </span>
            ) : null}
          </button>
          <NewSessionButton
            group={group}
            compact={compact}
            onNavigate={onNavigate}
          />
        </h3>
        </ProjectContextMenu>
        {expanded ? (
          <ul role="tree" aria-label={group.project.name}>
            {group.workstreams.map((w) => renderWorkstream(w, group.project, block, false))}
            {renderLoose(block, group)}
          </ul>
        ) : null}
      </section>
    );
  };

  /**
   * A block's sticky header. Dropping a focused session or workstream on
   * Active or All takes it out of Focus; on Focus, adds it at the top.
   */
  const renderBlockHeader = (
    block: Block,
    expanded: boolean,
    rollup: readonly TreeNode<PluginSidebarThread>[],
    options: ReactNode,
  ) => {
    const dropTarget: DropTarget =
      block === "focus"
        ? { kind: "focus", anchor: null, placement: "before" }
        : { kind: "unfocus", block };
    return (
      <h2
        id={`sys0-block-${block}`}
        // Spans the list's side padding too, so rails scrolling under it
        // stay hidden.
        className={cn(
          "sticky top-0 z-20 -mx-2 flex items-center bg-sidebar px-2",
          (sameTarget(target, dropTarget) ||
            // The flat layout has no project headers to light up.
            (layout === "flat" && target?.kind === "loose" && target.block === block)) &&
            "[&>button]:bg-accent",
        )}
        onDragOver={(event) => offer(event, dropTarget)}
        onDrop={onItemDrop}
      >
        <button
          type="button"
          aria-expanded={expanded}
          onClick={() => toggle(blockKey(block))}
          title={
            block === "focus"
              ? "What you're working on; drag sessions and workstreams here"
              : block === "active"
                ? `Sessions active in the last ${ACTIVE_WINDOW_HOURS}h, or that need you`
                : "Every other session"
          }
          className="group/block flex h-7 min-w-0 flex-1 items-center gap-1.5 rounded px-1 text-left text-[11px] font-semibold uppercase tracking-wider text-foreground/70 hover:text-foreground"
        >
          <span>{BLOCK_LABELS[block]}</span>
          {expanded ? null : (
            <RollupDot glyph={rollupGlyph(rollup.flatMap(subtreeThreads))} />
          )}
          <Icon
            name="ChevronRight"
            aria-hidden
            className={cn(
              "size-3 opacity-0 transition group-hover/block:opacity-70 group-focus-visible/block:opacity-70",
              expanded && "rotate-90",
              compact && "opacity-50",
            )}
          />
        </button>
        {options}
      </h2>
    );
  };

  const renderFocus = (options: ReactNode) => {
    const block = "focus";
    const expanded = !collapsed.has(blockKey(block));
    const rollup = placed.focus.flatMap((item) =>
      item.kind === "session" ? [item.session] : item.group.sessions,
    );
    const emptyTarget: DropTarget = { kind: "focus", anchor: null, placement: "before" };
    return (
      <div key={block} role="region" aria-labelledby={`sys0-block-${block}`} className="mb-4">
        {renderBlockHeader(block, expanded, rollup, options)}
        {expanded ? (
          placed.focus.length > 0 ? (
            <ul role="tree" aria-label={BLOCK_LABELS[block]}>
              {placed.focus.map((item) =>
                item.kind === "session"
                  ? renderNode(item.session, 0, null, item.project, null, {
                      kind: "focus",
                      key: item.key,
                    })
                  : renderWorkstream(item.group, item.project, block, true),
              )}
            </ul>
          ) : (
            <p
              onDragOver={(event) => offer(event, emptyTarget)}
              onDrop={onItemDrop}
              className={cn(
                "rounded px-1 py-1 text-xs text-muted-foreground",
                sameTarget(target, emptyTarget) && "bg-accent",
              )}
            >
              Drag sessions or workstreams here.
            </p>
          )
        ) : null}
      </div>
    );
  };

  const renderBlock = (block: "active" | "all", groups: Placed[], options: ReactNode = null) => {
    const expanded = !collapsed.has(blockKey(block));
    return (
      <div key={block} role="region" aria-labelledby={`sys0-block-${block}`} className="mb-4">
        {renderBlockHeader(block, expanded, groups.flatMap(sessionsOf), options)}
        {expanded ? (
          groups.length > 0 ? (
            layout === "flat" ? (
              <ul role="tree" aria-label={BLOCK_LABELS[block]}>
                {groups.flatMap((group) =>
                  group.workstreams.map((w) => renderWorkstream(w, group.project, block, true)),
                )}
                {renderSessions(
                  flattenGroups(groups),
                  (item) => item.session,
                  ({ project, session }) =>
                    renderNode(session, 0, null, project, null, { kind: "loose", block }),
                  true,
                )}
              </ul>
            ) : (
              groups.map((group) => renderGroup(block, group))
            )
          ) : (
            <p className="px-1 pb-1 text-xs text-muted-foreground">
              {block === "active"
                ? `Nothing active in the last ${ACTIVE_WINDOW_HOURS}h.`
                : "No other sessions."}
            </p>
          )
        ) : null}
      </div>
    );
  };

  return (
    // Hovering a row waits 500ms for its card; once one shows, the next
    // row's opens at once (Radix's skip delay).
    <TooltipProvider delayDuration={500}>
      <nav
        aria-label="Agents"
        className="h-full overflow-y-auto px-2 pb-2"
        onKeyDown={(event) => onTreeKeyDown(event, toggle)}
        onDragLeave={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
            setDrop(null);
            setTarget(null);
          }
        }}
      >
        {renderFocus(
          <OptionsMenu layout={layout} onLayout={setLayout} compact={compact} />,
        )}
        {renderBlock("active", placed.active)}
        {placed.all.length > 0 ? renderBlock("all", placed.all) : null}
      </nav>
      <RenameProjectDialog project={renaming} onClose={() => setRenaming(null)} />
      <WorkstreamNameDialog layout={layoutState} />
      <ArchiveWorkstreamDialog layout={layoutState} />
    </TooltipProvider>
  );
}

export default definePluginApp((app) => {
  app.slots.experimental_threadList({
    id: "tree",
    title: "sys0 agent tree",
    description:
      "Active and All blocks, by project (drag to reorder) or as one flat list, every thread nested under the one that spawned it.",
    component: ThreadList,
  });
  // Also in each session's thread menu (right-click a row, or the row's ⋯).
  app.slots.experimental_threadAction({
    id: "workstream",
    title: "Move to workstream",
    icon: "Folder",
    group: THREAD_ACTION_GROUPS.organize,
    useData: useActionData,
    item: workstreamAction,
  });
  app.slots.experimental_threadAction({
    id: "focus",
    title: "Add to Focus",
    icon: "Target",
    group: THREAD_ACTION_GROUPS.organize,
    useData: useActionData,
    item: focusAction,
  });
});
