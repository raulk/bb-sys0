// Optimistic stash writes, and what a session shows while they settle.

/** One stash write sent to bb; settle it with the same object. */
export interface StashWrite {
  readonly at: number | null;
  /** Unset while bb hasn't answered; true once it accepted, false once it rejected. */
  accepted?: boolean;
}

/**
 * The stash writes in flight per thread. bb applies a thread's writes in the
 * order they were sent, so while any are in flight a session shows its
 * newest write that wasn't rejected, or the value from before the first one.
 * A thread's record is dropped once all its writes have settled; the next
 * write starts from whatever the session then shows.
 */
export class StashWrites {
  private threads = new Map<
    string,
    { before: number | null; writes: StashWrite[] }
  >();

  /** Records a write of `at` to a thread whose session now shows `shown`. */
  begin(threadId: string, shown: number | null, at: number | null): StashWrite {
    let thread = this.threads.get(threadId);
    if (!thread) {
      thread = { before: shown, writes: [] };
      this.threads.set(threadId, thread);
    }
    const write: StashWrite = { at };
    thread.writes.push(write);
    return write;
  }

  /** Records bb's answer to `write` and returns what the session shows now. */
  settle(threadId: string, write: StashWrite, accepted: boolean): number | null {
    const thread = this.threads.get(threadId)!;
    write.accepted = accepted;
    let value = thread.before;
    for (const w of thread.writes) if (w.accepted !== false) value = w.at;
    if (thread.writes.every((w) => w.accepted !== undefined)) {
      this.threads.delete(threadId);
    }
    return value;
  }
}
