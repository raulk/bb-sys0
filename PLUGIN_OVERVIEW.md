sys0 is an integrated agent workspace for bb. Its first part is an agent
tree that replaces the sidebar thread list.

## What you get

- A sidebar thread list ("sys0 agent tree"), chosen under Settings →
  Appearance → Sidebar thread list.
- One section per project with active threads, named with the machines its
  threads run on in brackets.
- Top-level sessions sorted by the latest activity of the session or any of
  its subagents, with subagents one level down.
- Each row shows its agent provider's icon, a status indicator (a spinner
  while working, a pencil for an unsent draft), the title and how long ago
  it was last active. A pie appears once the context window is over half
  full. Hovering a row shows a card with the full title, the status in
  words, the agent, model, effort, fast mode, provider API, context use and
  last activity time. Archive and stash appear on the hovered row.
- Right-click a row, or long-press it on a phone, for bb's thread menu with
  Stash added.
- On phones, rows are taller, actions live in the long-press menu, and
  sessions with subagents show a count chip, before the time, that you tap
  to expand.
- Stash an inactive session to hide it without archiving: it moves, with its
  subagents, into a collapsed **Stashed** row at the bottom of its project.
  It comes back by itself when something in it needs you.

## How it works

The list reads bb's live sidebar view in the browser. The only thing it
stores is each stashed session's stash time, in this plugin's metadata on
that thread. It has no backend behavior.
