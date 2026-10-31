sys0 is an integrated agent workspace for bb. Its first part is an agent
tree in the thread side panel, prototyping a replacement for the sidebar
thread list.

## What you get

- An **Agents** tab in every thread's side panel.
- One section per project with active threads, named with the machines its
  threads run on in brackets.
- Top-level sessions sorted by the latest activity of the session or any of
  its subagents, with subagents one level down.
- Each row shows its agent provider's icon, a status indicator (a spinner
  while working), how long ago it was last active, the model and effort in muted
  text, a lightning icon for fast mode, a chip for the provider API, and a
  pie showing how full the context window is.
- Stash an inactive session to hide it without archiving: it moves, with its
  subagents, into a collapsed **Stashed** row at the bottom of its project.
  It comes back by itself when something in it needs you.

## How it works

The panel reads bb's live sidebar view in the browser. The only thing it
stores is each stashed session's stash time, in this plugin's metadata on
that thread. It has no backend behavior.
