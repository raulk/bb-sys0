# sys0

An integrated agent workspace for [bb](https://github.com/get-bb/bb), built as one
plugin that will take over the plugins we use today. Its first part is an
agent tree that replaces bb's sidebar thread list. Pick it under Settings →
Appearance → Sidebar thread list ("sys0 agent tree").

- `tree.ts` — builds the tree from bb's live sidebar view: projects, sessions
  (threads with no visible parent), and every descendant flattened one level
  under its session. A busy thread counts as active now; an idle one uses
  `latestAttentionAt`, the timestamp bb's own list sorts on. Stashed
  sessions (stash time in this plugin's thread metadata) go to a per-project
  stashed list; a stash ends when a thread in the session starts needing the
  user (question, input, error, failed send) after it. Only inactive
  sessions can be stashed.
- `agent-meta.ts` — what each row's hover card says: model, effort, fast mode,
  provider API (the model's `routeProviderId`, set only by multi-route
  providers such as Pi), and context fill (used tokens over the model's
  window), which is also drawn on the row past half the window.
- `row.ts` — which status glyph a row shows: waiting on you, running,
  failed, unsent draft (the pencil), unread, idle.
- `app.tsx` — registers the thread list and draws the rows: bb's provider
  icon and thread title, a [loading.dev](https://loading.dev) status
  indicator (Ring while working, Pulse while waiting on you, a pencil for an
  unsent draft, a dot otherwise), bb's thread menu on right-click and
  long-press with Stash added, bb's thread-shortcut attributes, a compact
  layout on phones, and the hover card (bb's registry tooltip, in
  `components/ui/tooltip.tsx`) from `sdk.threads.defaultExecutionOptions`
  plus the provider's model catalog, and `sdk.threads.context`.
- `server.ts` — empty; bb requires a server entry.

```
npm test            # tree, row and model-text behavior (node --test)
npm run typecheck
bb plugin install . # then pick it in Settings → Appearance → Sidebar thread list
bb plugin dev       # rebuild + reload on save
```
