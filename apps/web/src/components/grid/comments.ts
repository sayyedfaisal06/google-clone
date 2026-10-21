/** A comment in a thread on a cell (Insert > Comment), by a person. */
export interface CommentMessage {
  id: string;
  authorId: string;
  authorName: string;
  text: string;
  /** When it was written (ms since the epoch). */
  time: number;
}

/** A cell's comments: the first starts the thread, the rest are replies. */
export interface CommentThread {
  id: string;
  messages: CommentMessage[];
  resolved: boolean;
}

/**
 * A change to a thread. Changes merge (adding a message twice keeps one), so two people replying at
 * once both keep their replies. Comments aren't undone with edits, as in Sheets.
 */
export type CommentChange =
  /** Adds a message, starting the thread if it's new. */
  | { kind: 'add'; thread: string; message: CommentMessage }
  | { kind: 'resolve'; thread: string; resolved: boolean }
  /** Deletes a message; deleting the first deletes the thread. */
  | { kind: 'delete'; thread: string; message: string };

/** A thread with a change applied, or `undefined` when the change deletes it. */
export function changeThread(
  thread: CommentThread | undefined,
  change: CommentChange,
): CommentThread | undefined {
  switch (change.kind) {
    case 'add': {
      const current = thread?.id === change.thread ? thread : undefined;
      if (current?.messages.some((m) => m.id === change.message.id)) return current;
      const messages = [...(current?.messages ?? []), change.message].sort(
        (a, b) => a.time - b.time,
      );
      return { id: change.thread, messages, resolved: current?.resolved ?? false };
    }
    case 'resolve':
      return thread?.id === change.thread ? { ...thread, resolved: change.resolved } : thread;
    case 'delete': {
      if (thread?.id !== change.thread) return thread;
      if (thread.messages[0]?.id === change.message) return undefined;
      return { ...thread, messages: thread.messages.filter((m) => m.id !== change.message) };
    }
  }
}
