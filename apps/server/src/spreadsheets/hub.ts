import type { Response } from 'express';

/** A session listening to a spreadsheet's events (Server-Sent Events). */
export interface Listener {
  spreadsheetId: string;
  sessionId: string;
  /** Who it is, as others see them. */
  user: { id: string; name: string };
  /** Their account's email (to work out their access; not shown to others). */
  email: string;
  res: Response;
}

/** How often an idle stream gets a comment line, so proxies don't close it. */
const HEARTBEAT_MS = 25_000;

/**
 * Who has each spreadsheet open, and the event streams to them: saved edits, title changes, and
 * presence (joins, leaves, selections), like Sheets' /bind channel.
 */
export class Hub {
  readonly #rooms = new Map<string, Set<Listener>>();
  readonly #heartbeat = setInterval(() => {
    for (const room of this.#rooms.values()) {
      for (const listener of room) listener.res.write(': ping\n\n');
    }
  }, HEARTBEAT_MS);

  constructor() {
    this.#heartbeat.unref();
  }

  /** Adds a listener; it's told who else is here, and they're told it joined. */
  join(listener: Listener) {
    let room = this.#rooms.get(listener.spreadsheetId);
    if (!room) {
      room = new Set();
      this.#rooms.set(listener.spreadsheetId, room);
    }
    const others = [...room].map(({ sessionId, user }) => ({ sessionId, user }));
    room.add(listener);
    send(listener, 'presence', { sessions: others });
    this.broadcast(
      listener.spreadsheetId,
      'join',
      { sessionId: listener.sessionId, user: listener.user },
      { except: listener.sessionId },
    );
  }

  leave(listener: Listener) {
    const room = this.#rooms.get(listener.spreadsheetId);
    if (!room?.delete(listener)) return;
    if (room.size === 0) this.#rooms.delete(listener.spreadsheetId);
    this.broadcast(listener.spreadsheetId, 'leave', { sessionId: listener.sessionId });
  }

  /** Sends an event to everyone with the spreadsheet open (`id` lets a reconnect resume). */
  broadcast(
    spreadsheetId: string,
    event: string,
    data: unknown,
    options: { id?: number; except?: string } = {},
  ) {
    for (const listener of this.#rooms.get(spreadsheetId) ?? []) {
      if (listener.sessionId !== options.except) send(listener, event, data, options.id);
    }
  }

  /**
   * After a spreadsheet's sharing changed, tells everyone with it open what they may now do; anyone
   * who may no longer open it is told so, and their stream ends.
   */
  accessChanged(spreadsheetId: string, access: (listener: Listener) => string | null) {
    for (const listener of [...(this.#rooms.get(spreadsheetId) ?? [])]) {
      const now = access(listener);
      send(listener, 'access', { access: now });
      if (now) continue;
      listener.res.end();
      this.leave(listener);
    }
  }

  /** Ends every stream (on shutdown, so the server can close). */
  closeAll() {
    clearInterval(this.#heartbeat);
    for (const room of this.#rooms.values()) {
      for (const listener of room) listener.res.end();
    }
    this.#rooms.clear();
  }
}

export function send(listener: Listener, event: string, data: unknown, id?: number) {
  const idLine = id === undefined ? '' : `id: ${id}\n`;
  listener.res.write(`${idLine}event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}
