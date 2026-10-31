# sys0

An integrated agent workspace for [bb](https://github.com/get-bb/bb), built as one
plugin that will take over the plugins we use today. Its first part is an
agent tree, drawn as a fixed **Agents** tab in the thread side panel so bb's
own sidebar stays in place.

- `tree.ts` — builds the tree from bb's live sidebar view: projects, sessions
  (threads with no visible parent), and every descendant flattened one level
  under its session. A busy thread counts as active now; an idle one uses
  `latestAttentionAt`, the timestamp bb's own list sorts on. Stashed
  sessions (stash time in this plugin's thread metadata) go to a per-project
  stashed list; a stash ends when a thread in the session starts needing the
  user (question, input, error, failed send) after it. Only inactive
  sessions can be stashed.
- `agent-meta.ts` — the muted model text on each row: short model name and
  effort, a lightning icon when the service tier is fast, a chip naming the
  provider API (the model's `routeProviderId`, set only by multi-route
  providers such as Pi), and the context fill (used tokens over the model's
  window).
- `app.tsx` — registers the tab and draws the rows: bb's provider icon and
  thread title, a [loading.dev](https://loading.dev) status indicator (Ring
  while working, Pulse while waiting on you, a dot otherwise), the model text
  from `sdk.threads.defaultExecutionOptions` plus the provider's model
  catalog, and a context pie from `sdk.threads.context`.
- `server.ts` — empty; bb requires a server entry.

```
npm test            # tree.ts behavior (node --test)
npm run typecheck
bb plugin install . # then open any thread's side panel → Agents
bb plugin dev       # rebuild + reload on save
```
