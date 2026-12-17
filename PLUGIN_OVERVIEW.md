sys0 is an integrated agent workspace for bb. Its first part is an agent
tree that replaces the sidebar thread list.

## What you get

- A sidebar thread list ("sys0 agent tree"), chosen under Settings →
  Appearance → Sidebar thread list.
- Two blocks: **Active** (sessions with activity in the last 24 hours, or
  anything running or waiting on you; an old failure ages into All with its
  red mark) and **All** (every other session). Each
  is grouped by project, with a chip at the end of each project header for
  each machine its threads run on; each session shows in one block only.
- The real thread tree: every thread sits under the thread that spawned it,
  however deep, newest activity first at every level (pinned sessions
  first). Each level indents one step, and an open session with children
  ends with a small gap.
- Hierarchy reads through type, ink and space together: sessions use 13px
  titles, everything nested 12px on shorter rows; titles are darkest,
  nested titles lighter, project names and block titles lighter still, all
  at WCAG AA contrast; the gaps grow from session groups to projects to
  blocks.
- An idle row has no status mark and no slot for one, so idle sessions'
  titles line up with their project name.
- Hovering a row with children turns its sub-agent squares, after the
  title, into the expand chevron in the same place, so the title never
  moves (an expanded row keeps the slot empty at rest); projects and blocks show
  theirs on hover too. A collapsed session shows
  how many of its sub-agents are working right now and a dot for the most
  urgent status inside (waiting on you, failed, running, unread), so
  nothing needing you disappears. Blocks and projects show no counts, only
  that dot when collapsed.
- Options (the sliders button in the Focus header) switches the layout:
  **Group by project** (above) or **Flat list**, one list per block across
  projects, newest first. Each session starts with its project's name in
  muted lowercase and an angle bracket ("refs ›"); clicking it opens the
  thread and unfolds its sub-agents if folded. Its status mark
  sits after the chip so every chip lines up on the left. The choice is kept
  in this browser.
- Every row's status mark (unread, waiting, failed, working, draft) sits at
  the far right, after the time, in a slot each row keeps, so titles start at
  one edge and times form a column.
- Within each list (each project in the grouped layout, each block in the
  flat one), sessions with anything unread come first, then the read ones. Unread titles are semibold (600) at full ink; read
  ones are regular (400). A session you open stays above the line until you
  open another thread, so it doesn't jump away as bb marks it read.
- Status and decay live in one line per session, which also draws the
  tree. It is a single measured SVG path down the session's visible rows,
  drawn the way Fumadocs draws its table of contents: straight down each
  row's column, with a diagonal wherever the indent changes, so the line
  steps right into a sub-agent's column and back. Sessions' lines run down
  the list's left margin with a small gap between them. Each stretch in one
  state is one path, so dashes and dots run on unbroken. Shape, colour
  and motion carry the state: a yellow wave flowing fast means the thread
  itself is working; a gentler, lighter yellow wave flowing slowly means
  only its sub-agents or background agents are; an amber pulsing zigzag
  means something in it waits on you; red dashes mean something failed
  (work outranks failure, so an old failed worker doesn't turn a busy
  session red); green dots mean unread. Otherwise it's a straight grey
  line, strongest for activity within the hour and fading to faint at a
  week. There is no separate status dot; an unsent draft keeps its pencil
  after the title.
- A collapsed row shows a small square per sub-agent below it, coloured the
  same way, most urgent first, up to six and then "+N".
- In the flat layout, sessions sit under Pinned, Today, Yesterday, This week
  and Older headings, unread first under each.
- **Workstreams** bucket related sessions inside a project. Create one from
  a project header's right-click menu (**New workstream…**) or a session's
  thread menu (**Move to workstream → New workstream…**). In the grouped
  layout a project lists its workstreams first, each under a small heading,
  then its other sessions under **Other sessions**; in the flat layout the
  workstreams come first, their headings naming the project. A workstream
  shows in Active while any of its sessions is active, else in All.
- **Focus**, above Active, holds whatever you care about right now:
  sessions and whole workstreams, in your order. What's in Focus shows only
  there.
- Drag to organise: a session onto a workstream heading (or between its
  rows) moves it in; onto its project header takes it out again; onto Focus
  (the header, or between focused rows) focuses it; a session or workstream
  dropped on the Active or All header leaves Focus (and a session leaves its
  workstream), which is how to take one out in the flat layout. Drag a
  workstream heading to reorder workstreams, or within Focus. Projects
  still reorder by dragging their headers.
- Right-click a workstream heading for Add to/Remove from Focus, Rename,
  Ungroup sessions (deletes the workstream, keeps the sessions) and
  **Archive workstream…**, which archives every session in it, sub-agents
  included, after confirming.
- Right-click a project chip, or a project header in the grouped layout, and
  pick **Rename project…** to rename it everywhere in bb (the personal
  project can't be renamed).
- Each row shows a status mark (amber while it waits on you, red when it
  failed, a pencil for an unsent draft, a dot when unread, a sliding-dots
  animation while working, nothing when idle), the title (shimmering while
  the agent works), pin, fork and "parent archived" marks, its agent
  provider's icon and how long ago it was last active (for a row with
  children, the newest activity below it). Hovering a row shows a card
  with the full title, the status in words, the agent, model, effort, fast
  mode, provider API, context use, origin and activity times. Archive
  appears on the hovered row.
- Opening a thread expands everything above it. Arrow keys move through the
  tree like a file tree.
- Right-click a row, or long-press it on a phone, for bb's thread menu.
- On phones, rows are taller, actions live in the long-press menu, and a
  row with children shows its squares and the chevron side by side after its
  title; wide screens without hover (tablets) get the same.

## How it works

The list reads bb's live sidebar view in the browser and stores which rows
you collapsed in this browser. Workstreams, Focus and their order live in
the plugin's own storage on the bb server, so every browser and device sees
the same layout; changes show at once and sync to other open windows.
