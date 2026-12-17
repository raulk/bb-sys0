# sys0

An integrated agent workspace for [bb](https://github.com/get-bb/bb), built as one
plugin that will take over the plugins we use today. Its first part is an
agent tree that replaces bb's sidebar thread list. Pick it under Settings →
Appearance → Sidebar thread list ("sys0 agent tree").

- `tree.ts` — builds the tree from bb's live sidebar view. Every thread
  nests under the thread that spawned it, at any depth. Sessions (threads
  with no visible parent) sort pinned first, then by the newest activity
  anywhere below them; children sort by that newest activity alone. A thread whose parent is
  archived or hidden becomes a session marked detached. Sessions split into
  two blocks, each grouped by project in bb's project order: **Active**
  (anything in the session active within the last 24h, or running, working
  in the background or waiting on the user now; a failure alone ages into
  All) and **All** (the rest), so each
  thread has one row. Dragging a project header moves the project in bb's
  order (`projects.reorder`, the same order Settings → Projects edits); the
  personal project stays put. A busy thread counts as active now; an idle
  one uses `latestAttentionAt`, the timestamp bb's own list sorts on.
- `agent-meta.ts` — what each row's hover card says: model, effort, fast mode,
  provider API (the model's `routeProviderId`, set only by multi-route
  providers such as Pi), and context fill (used tokens over the model's
  window), shown only in the hover card.
- `row.ts` — which status a row shows: waiting on you, running, failed,
  unsent draft (the pencil), unread, idle; and the most urgent status
  hidden inside a collapsed node.
- `app.tsx` — registers the thread list and draws the rows: bb's provider
  icon after the title, a status glyph left of the title (pulsing amber
  waiting on you, red failed, a pencil for an unsent draft, a dot for
  unread, [loading.dev](https://loading.dev)'s Slide while working, nothing
  when idle; a row with children has an expand handle after its title,
  where a collapsed row's sub-agent squares sit, which turns into the
  chevron on hover without moving the title; a collapsed row shows how many sub-agents below it are
  working now (running a turn or background work) and their most urgent
  status; there are no other counts), an Options menu in the Focus header
  that switches both blocks between grouped by project and one flat list
  with the project's name in muted lowercase and an angle bracket before
  each session (kept per browser in `sys0:layout`), and a right-click
  project menu on chips and headers whose Rename calls `projects.update`, one 18px indent step per depth with branching status traces, the
  child's status under its parent's title, fork, pin and detached marks, a
  shimmering title while
  working (motion-primitives' TextShimmer, adapted in
  `components/ui/text-shimmer.tsx`), bb's thread menu on right-click and
  long-press, bb's thread-shortcut attributes, file-tree arrow keys
  (up/down between rows, right expands or enters, left collapses or goes to
  the parent), tree roles and levels for screen readers, the path to the
  open thread expanded when it opens, a compact
  layout on phones, and the hover card (bb's registry tooltip, in
  `components/ui/tooltip.tsx`) from `sdk.threads.defaultExecutionOptions`
  plus the provider's model catalog, and `sdk.threads.context`.
- `layout.ts` — workstreams and Focus, pure so it runs under `node --test`:
  the layout document (workstreams per project, root session → workstream,
  the Focus list, manual order inside each workstream), the operations on
  it, and `placeLayout`, which places the tree with it. A workstream moves
  as a unit (Active when any of its sessions is, else All); focused
  sessions and workstreams leave Active/All; loose sessions keep the tree's
  recency and unread-first order. Ids the tree doesn't show are ignored,
  never pruned, so unarchiving a session puts it back where it was.
- `workstreams.tsx` — the client store (`useLayoutDoc`: optimistic, then the
  server's copy, live over the `layout` realtime channel), the New/Rename
  and Archive dialogs, the workstream header menu (Add to/Remove from
  Focus, Rename, Ungroup sessions, Archive workstream), and the two thread
  actions bb shows in every session's menu: Move to workstream and Add to
  Focus.
- `server.ts` — keeps the layout document in plugin storage (`layout` key)
  and applies operations one at a time (RPC `get`, `apply`), publishing
  each new copy; `archiveWorkstream` archives each session through
  `threads.archive` (sub-agents follow) and then marks the workstream
  archived.

```
npm test            # tree, row, trace, layout and model-text behavior (node --test)
npm run typecheck
bb plugin install . # then pick it in Settings → Appearance → Sidebar thread list
bb plugin dev       # rebuild + reload on save
```
