// Workstreams and Focus in the browser: the shared layout document (loaded
// once, kept current by the server's broadcasts), the dialogs that name and
// archive workstreams, the workstream header's menu, and the two thread
// actions ("Move to workstream", "Add to Focus") bb shows in every thread's
// menu. The list itself (app.tsx) places and draws the tree with the document.
import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import type { ReactNode } from "react";
import { useRealtime, useRpc, type PluginRpcClient } from "@get-bb/plugin-sdk/app";
import * as ContextMenu from "@radix-ui/react-context-menu";
import * as Dialog from "@radix-ui/react-dialog";
import { Icon } from "@/components/ui/icon";
import { usePortalScopeProps } from "@/lib/portal-scope";
import {
  EMPTY_LAYOUT,
  LAYOUT_CHANNEL,
  applyOp,
  parseLayout,
  threadKey,
  wsKey,
  type LayoutDoc,
  type ClientOp,
  type Workstream,
} from "./layout";
import type { rpcContract } from "./server";

type Rpc = PluginRpcClient<typeof rpcContract>;

// ---- The shared document ------------------------------------------------

/** A tiny store, shared by the list and the thread actions in this page. */
function createStore<V>(initial: V) {
  let value = initial;
  const listeners = new Set<() => void>();
  return {
    get: () => value,
    set(next: V) {
      if (Object.is(next, value)) return;
      value = next;
      for (const listener of listeners) listener();
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
}

const layoutStore = createStore<LayoutDoc>(EMPTY_LAYOUT);
let loadStarted = false;
/** True once the server's copy arrived, or failed to (then the list goes on without it). */
const readyStore = createStore(false);
/** Whether the sys0 list is on screen; its dialogs live there, so the thread actions hide without it. */
let listMounted = 0;
export function useListMounted() {
  useEffect(() => {
    listMounted += 1;
    return () => void (listMounted -= 1);
  }, []);
}

export interface LayoutState {
  doc: LayoutDoc;
  /** Applies operations here at once, then on the server, which has the last word. */
  apply: (...ops: ClientOp[]) => Promise<void>;
  rpc: Rpc;
}

/** The document and how to change it, without a realtime subscription of its own. */
function useLayoutState(): LayoutState {
  const rpc = useRpc<typeof rpcContract>();
  const doc = useSyncExternalStore(layoutStore.subscribe, layoutStore.get);
  useEffect(() => {
    if (loadStarted) return;
    loadStarted = true;
    rpc.call("get", null).then(
      (loaded) => {
        layoutStore.set(parseLayout(loaded));
        readyStore.set(true);
      },
      (cause) => {
        console.error("sys0: couldn't load the layout", cause);
        loadStarted = false;
        readyStore.set(true);
      },
    );
  }, [rpc]);
  const apply = useCallback(
    async (...ops: ClientOp[]) => {
      if (ops.length === 0) return;
      layoutStore.set(ops.reduce(applyOp, layoutStore.get()));
      try {
        layoutStore.set(parseLayout(await rpc.call("apply", { ops })));
      } catch (cause) {
        console.error("sys0: couldn't save the layout", cause);
        layoutStore.set(parseLayout(await rpc.call("get", null)));
      }
    },
    [rpc],
  );
  return { doc, apply, rpc };
}

/** The list's copy: also follows other windows' changes, and says when it has loaded. */
export function useLayoutDoc(): LayoutState & { ready: boolean } {
  const state = useLayoutState();
  const ready = useSyncExternalStore(readyStore.subscribe, readyStore.get);
  useRealtime(LAYOUT_CHANNEL, (payload) => layoutStore.set(parseLayout(payload)));
  return { ...state, ready };
}

const newId = () =>
  `ws_${(globalThis.crypto?.randomUUID?.() ?? `${Date.now()}${Math.random()}`).replace(/-/g, "").slice(0, 12)}`;

// ---- Dialog requests ----------------------------------------------------
// Thread actions run outside the list, so they ask for a dialog through these
// stores and the list, which renders the dialogs, answers.

type NameRequest =
  | { mode: "create"; projectId: string; projectName: string; threadIds: string[]; focus?: boolean }
  | { mode: "rename"; workstream: Workstream };
const nameRequest = createStore<NameRequest | null>(null);
export const requestWorkstreamName = (request: NameRequest) => nameRequest.set(request);

export interface ArchiveRequest {
  workstream: Workstream;
  /** Root sessions to archive; their sub-agents go with them. */
  threadIds: string[];
  /** Every thread that will be archived, sub-agents included. */
  threadCount: number;
}
const archiveRequest = createStore<ArchiveRequest | null>(null);
export const requestArchiveWorkstream = (request: ArchiveRequest) => archiveRequest.set(request);

const dialogClass =
  "fixed top-1/3 left-1/2 z-50 w-80 -translate-x-1/2 rounded-lg bg-popover p-4 text-popover-foreground shadow-lg ring-1 ring-border";
const buttonClass = "h-7 rounded-md px-3 text-xs hover:bg-accent";
const primaryClass =
  "h-7 rounded-md bg-primary px-3 text-xs text-primary-foreground disabled:opacity-50";

/** Names a new workstream, or renames one. Same look as Rename project. */
export function WorkstreamNameDialog({ layout }: { layout: LayoutState }) {
  const request = useSyncExternalStore(nameRequest.subscribe, nameRequest.get);
  const portalScope = usePortalScopeProps();
  const [name, setName] = useState("");
  useEffect(() => {
    setName(request?.mode === "rename" ? request.workstream.name : "");
  }, [request]);
  const close = () => nameRequest.set(null);
  const trimmed = name.trim();
  const submit = () => {
    if (!request || !trimmed) return;
    if (request.mode === "rename") {
      void layout.apply({ op: "renameWorkstream", id: request.workstream.id, name: trimmed });
    } else {
      const id = newId();
      void layout.apply(
        { op: "createWorkstream", id, projectId: request.projectId, name: trimmed, threadIds: request.threadIds },
        ...(request.focus ? [{ op: "focusAdd", key: wsKey(id) } as const] : []),
      );
    }
    close();
  };
  return (
    <Dialog.Root open={request !== null} onOpenChange={(open) => !open && close()}>
      <Dialog.Portal>
        <Dialog.Overlay {...portalScope} className="fixed inset-0 z-50 bg-black/30" />
        <Dialog.Content {...portalScope} className={dialogClass}>
          <Dialog.Title className="text-sm font-medium">
            {request?.mode === "rename" ? "Rename workstream" : "New workstream"}
          </Dialog.Title>
          <Dialog.Description className="mt-1 text-xs text-muted-foreground">
            {request?.mode === "create"
              ? request.threadIds.length
                ? `In ${request.projectName}, with this session.`
                : `In ${request.projectName}. Drag sessions into it.`
              : "Groups sessions in this project."}
          </Dialog.Description>
          <form
            className="mt-3 flex flex-col gap-3"
            onSubmit={(event) => {
              event.preventDefault();
              submit();
            }}
          >
            <input
              autoFocus
              value={name}
              onChange={(event) => setName(event.target.value)}
              onFocus={(event) => event.currentTarget.select()}
              aria-label="Workstream name"
              maxLength={120}
              className="h-8 rounded-md bg-background px-2 text-sm outline-none ring-1 ring-border focus:ring-2 focus:ring-ring"
            />
            <div className="flex justify-end gap-2">
              <Dialog.Close className={buttonClass}>Cancel</Dialog.Close>
              <button type="submit" disabled={!trimmed} className={primaryClass}>
                {request?.mode === "rename" ? "Rename" : "Create"}
              </button>
            </div>
          </form>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

/**
 * Confirms archiving a workstream with what it will take, then archives its
 * sessions through the server and reports any that failed.
 */
export function ArchiveWorkstreamDialog({ layout }: { layout: LayoutState }) {
  const request = useSyncExternalStore(archiveRequest.subscribe, archiveRequest.get);
  const portalScope = usePortalScopeProps();
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<string | null>(null);
  useEffect(() => {
    setBusy(false);
    setResult(null);
  }, [request]);
  const close = () => archiveRequest.set(null);
  const sessions = request?.threadIds.length ?? 0;
  const confirm = async () => {
    if (!request || busy) return;
    setBusy(true);
    try {
      const out = await layout.rpc.call("archiveWorkstream", {
        id: request.workstream.id,
        threadIds: request.threadIds,
      });
      if (out.failed === 0) return close();
      setResult(`Archived ${out.archived}; ${out.failed} couldn't be archived.`);
    } catch (cause) {
      setResult(cause instanceof Error ? cause.message : "Couldn't archive the workstream.");
    }
    setBusy(false);
  };
  return (
    <Dialog.Root open={request !== null} onOpenChange={(open) => !open && close()}>
      <Dialog.Portal>
        <Dialog.Overlay {...portalScope} className="fixed inset-0 z-50 bg-black/30" />
        <Dialog.Content {...portalScope} className={dialogClass}>
          <Dialog.Title className="text-sm font-medium">
            Archive {request?.workstream.name ?? "workstream"}?
          </Dialog.Title>
          <Dialog.Description className="mt-1 text-xs text-muted-foreground">
            {sessions === 0
              ? "It has no sessions. The workstream goes away."
              : `Archives ${sessions} session${sessions === 1 ? "" : "s"}${
                  request && request.threadCount > sessions
                    ? ` and their sub-agents, ${request.threadCount} threads in all`
                    : ""
                }. You can unarchive them from bb's archive.`}
          </Dialog.Description>
          {result ? <p className="mt-2 text-xs text-destructive">{result}</p> : null}
          <div className="mt-3 flex justify-end gap-2">
            <Dialog.Close className={buttonClass}>{result ? "Close" : "Cancel"}</Dialog.Close>
            {result ? null : (
              <button type="button" autoFocus disabled={busy} onClick={() => void confirm()} className={primaryClass}>
                {busy ? "Archiving…" : "Archive"}
              </button>
            )}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

const itemClass =
  "flex h-7 cursor-default select-none items-center gap-2 rounded px-2 outline-none data-[disabled]:opacity-50 data-[highlighted]:bg-accent data-[highlighted]:text-foreground";

/** Right-click (or long-press) on a workstream header. */
export function WorkstreamContextMenu({
  workstream,
  focused,
  layout,
  onArchive,
  children,
}: {
  workstream: Workstream;
  focused: boolean;
  layout: LayoutState;
  onArchive: () => void;
  children: ReactNode;
}) {
  const portalScope = usePortalScopeProps();
  return (
    <ContextMenu.Root>
      <ContextMenu.Trigger asChild onContextMenu={(event) => event.stopPropagation()}>
        {children}
      </ContextMenu.Trigger>
      <ContextMenu.Portal>
        <ContextMenu.Content
          {...portalScope}
          collisionPadding={8}
          className="z-50 min-w-44 rounded-md bg-popover p-1 text-xs text-popover-foreground shadow-lg ring-1 ring-border"
        >
          <ContextMenu.Label className="truncate px-2 py-1 text-[11px] font-medium text-muted-foreground">
            {workstream.name}
          </ContextMenu.Label>
          <ContextMenu.Item
            onSelect={() =>
              void layout.apply(
                focused
                  ? { op: "focusRemove", key: wsKey(workstream.id) }
                  : { op: "focusAdd", key: wsKey(workstream.id) },
              )
            }
            className={itemClass}
          >
            <Icon name="Target" className="size-3" />
            {focused ? "Remove from Focus" : "Add to Focus"}
          </ContextMenu.Item>
          <ContextMenu.Item
            onSelect={() => requestWorkstreamName({ mode: "rename", workstream })}
            className={itemClass}
          >
            <Icon name="Edit" className="size-3" />
            Rename…
          </ContextMenu.Item>
          <ContextMenu.Item
            onSelect={() => void layout.apply({ op: "deleteWorkstream", id: workstream.id })}
            className={itemClass}
          >
            <Icon name="Folder" className="size-3" />
            Ungroup sessions
          </ContextMenu.Item>
          <ContextMenu.Separator className="my-1 h-px bg-border" />
          <ContextMenu.Item onSelect={onArchive} className={itemClass}>
            <Icon name="Archive" className="size-3" />
            Archive workstream…
          </ContextMenu.Item>
        </ContextMenu.Content>
      </ContextMenu.Portal>
    </ContextMenu.Root>
  );
}

// ---- Thread actions -----------------------------------------------------

const NONE = "__none";
const NEW = "__new";

/** What both thread actions read: the document, and the project names for the New dialog. */
export interface ActionData {
  layout: LayoutState;
}

export function useActionData(): ActionData {
  return { layout: useLayoutState() };
}

/** Only sessions (root threads) are bucketed; sub-agents follow their session. */
const isSession = (thread: { parentThreadId: string | null; archivedAt: number | null }) =>
  thread.parentThreadId === null && thread.archivedAt === null;

export function workstreamAction({
  thread,
  data,
}: {
  thread: { id: string; projectId: string; parentThreadId: string | null; archivedAt: number | null };
  data: ActionData;
}) {
  if (!isSession(thread) || listMounted === 0) return null;
  const { doc, apply } = data.layout;
  const options = doc.workstreams.filter(
    (w) => w.projectId === thread.projectId && w.archivedAt === null,
  );
  const current = doc.members[thread.id];
  const currentName = options.find((w) => w.id === current)?.name;
  return {
    label: "Move to workstream",
    detail: currentName,
    icon: "Folder",
    choices: {
      items: [
        ...options.map((w) => ({ id: w.id, label: w.name, selected: w.id === current })),
        ...(currentName ? [{ id: NONE, label: "No workstream" }] : []),
        { id: NEW, label: "New workstream…", icon: "FolderPlus" },
      ],
    },
    run({ value }: { value?: string }) {
      if (value === NEW) {
        requestWorkstreamName({
          mode: "create",
          projectId: thread.projectId,
          projectName: projectNames.get(thread.projectId) ?? "this project",
          threadIds: [thread.id],
        });
      } else if (value) {
        void apply({ op: "assign", threadId: thread.id, workstreamId: value === NONE ? null : value });
      }
    },
  };
}

export function focusAction({
  thread,
  data,
}: {
  thread: { id: string; projectId: string; parentThreadId: string | null; archivedAt: number | null };
  data: ActionData;
}) {
  if (!isSession(thread) || listMounted === 0) return null;
  const { doc, apply } = data.layout;
  const key = threadKey(thread.id);
  const focused = doc.focus.includes(key);
  return {
    label: focused ? "Remove from Focus" : "Add to Focus",
    icon: "Target",
    run() {
      void apply(focused ? { op: "focusRemove", key } : { op: "focusAdd", key });
    },
  };
}

/** Project names for dialogs opened from a thread menu; the list keeps it current. */
export const projectNames = new Map<string, string>();
