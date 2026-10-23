import { isAxiosError } from 'axios';
import { api } from '@spreedsheet-ai/ui/api';
import { colorIndex, PERSON_COLORS } from '@spreedsheet-ai/ui/user';
import type { User } from '@spreedsheet-ai/ui/user';

import { Editor } from '../editor/editor.ts';
import { DocModel } from '../editor/model.ts';
import type { Mutation } from '../editor/mutations.ts';
import { firstPageThumbnail } from '../editor/render.ts';
import { transformLists, transformPosition } from '../editor/transform.ts';
import { renameDocument } from './documents.ts';
import type { LoadedDocument, SavedChanges } from './documents.ts';

/** Changes made within this long of each other are saved together (Docs' 200 ms throttle). */
const SAVE_DELAY_MS = 200;
/** At most this many bundles go in one save (the server's limit). */
const MAX_BUNDLES = 100;
/** Waits between attempts after a failed save, doubling up to the last. */
const RETRY_MS = [1_000, 2_000, 5_000, 10_000, 30_000];
/** How long after "leaving" the page a lost connection still isn't shown (in case it stays). */
const LEAVING_MS = 3_000;
/** A snapshot is uploaded after this many revisions, or this long after the last one. */
const SNAPSHOT_REVISIONS = 50;
const SNAPSHOT_MS = 5 * 60 * 1000;
/** Selections are sent at most this often. */
const PRESENCE_MS = 250;
/** The picture on the document's card is this wide (twice the card, for sharp screens). */
const THUMBNAIL_WIDTH = 416;

/** Where someone has selected, and the revision they had then. */
export interface PresenceSelection {
  anchor: number;
  focus: number;
  revision: number;
}

/** Someone else with the document open (one per browser tab). */
export interface Collaborator {
  sessionId: string;
  user: User;
  color: string;
}

/** "Saved to Drive", "Saving…", or offline (not connected, or saving failed). */
export type SaveStatus = 'saved' | 'saving' | 'offline';

export interface SyncState {
  title: string;
  status: SaveStatus;
  /** When changes were last all saved (after saving some), for the status after the title. */
  savedAt: number | null;
  collaborators: readonly Collaborator[];
}

/**
 * Keeps a document in step with the server and everyone else who has it open, as Docs does with
 * /save and /bind (see docs/GOOGLE_DOCS_DATA_SYNC.md).
 *
 * Changes made here are applied at once and saved in the background, one save at a time, all
 * those made since the last save going as one bundle (one revision, §4.4). The server orders
 * everyone's bundles into revisions and streams them to the other sessions. When someone else's
 * change arrives before ours are saved, it's transformed past ours, and ours past it (OT, with ours
 * keeping priority, as Docs' client rebase does, §5.3), then applied; a save sent meanwhile is
 * refused (it was based on an older revision) and sent again, transformed. So every session ends
 * up with the same document.
 */
export class SyncClient {
  readonly editor: Editor;
  readonly documentId: string;
  /** This tab (the same person may have it open in several). */
  readonly sessionId = crypto.randomUUID();
  #user: User;
  /** The last revision applied here. */
  #revision: number;
  #snapshotRevision: number;
  #snapshotAt = Date.now();
  /** The document has a picture for its card on the home page. */
  #hasThumbnail: boolean;
  /** Stopped: a snapshot (and picture) is saved once changes are, for the home page. */
  #closing = false;
  /** Changes made here not yet saved, oldest first, a bundle each. */
  #pending: Mutation[][] = [];
  /** How many of the oldest pending bundles are in the save under way (they can't change). */
  #sent = 0;
  #saving = false;
  /** After a refused save: the revision to catch up to before saving again. */
  #waitFor = 0;
  #saveTimer = 0;
  #retries = 0;
  #failed = false;
  #events: EventSource | null = null;
  #connected = false;
  /** The page is being left or reloaded: its connection closing then isn't shown as lost. */
  #leaving = false;
  #leavingTimer = 0;
  #reconnectTimer = 0;
  #sentSelection = '';
  #presenceTimer = 0;
  #state: SyncState;
  readonly #listeners = new Set<() => void>();
  #unsubscribeEditor: (() => void) | null = null;

  constructor(loaded: LoadedDocument, user: User) {
    this.documentId = loaded.id;
    this.#user = user;
    const model = loaded.snapshot ? DocModel.fromSnapshot(loaded.snapshot) : new DocModel();
    for (const changes of loaded.operations) model.applyAll(changes.ops);
    this.editor = new Editor(model);
    this.#revision = loaded.revision;
    this.#snapshotRevision = loaded.snapshotRevision;
    this.#hasThumbnail = loaded.thumbnailAt !== null;
    this.#state = { title: loaded.title, status: 'saved', savedAt: null, collaborators: [] };
  }

  /** Starts saving changes and listening for others'. */
  start() {
    this.#closing = false;
    this.editor.onOps = (ops) => this.#queue(ops);
    this.#unsubscribeEditor = this.editor.subscribe(() => this.#selectionChanged());
    this.#connect();
    document.addEventListener('visibilitychange', this.#onVisibilityChange);
    window.addEventListener('beforeunload', this.#onBeforeUnload);
  }

  stop() {
    this.editor.onOps = null;
    this.#unsubscribeEditor?.();
    this.#unsubscribeEditor = null;
    this.#events?.close();
    this.#events = null;
    this.#connected = false;
    clearTimeout(this.#reconnectTimer);
    clearTimeout(this.#presenceTimer);
    this.#presenceTimer = 0;
    document.removeEventListener('visibilitychange', this.#onVisibilityChange);
    window.removeEventListener('beforeunload', this.#onBeforeUnload);
    // Unsaved changes still go (the request outlives the page's components), then a snapshot and
    // picture of what was left, for the home page.
    clearTimeout(this.#saveTimer);
    this.#closing = true;
    void this.#save().then(() => this.#saveSnapshot(true));
  }

  getState = (): SyncState => this.#state;

  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  /** Renames the document, for everyone. */
  async rename(title: string) {
    const trimmed = title.trim();
    if (!trimmed || trimmed === this.#state.title) return;
    const before = this.#state.title;
    this.#setState({ title: trimmed });
    try {
      await renameDocument(this.documentId, trimmed);
    } catch (error) {
      this.#setState({ title: before });
      throw error;
    }
  }

  /** A new name (the server has it): others see it once the event stream reconnects. */
  setUser(user: User) {
    if (user.name === this.#user.name) return;
    this.#user = user;
    if (this.#events) this.#connect();
  }

  // ---------------------------------------------------------------------------------------------
  // Saving

  #queue(ops: Mutation[]) {
    if (ops.length === 0) return;
    // Everything changed since the last save goes as one bundle, typing run together.
    const last = this.#pending.at(-1);
    if (last && this.#pending.length > this.#sent) {
      for (const op of ops) {
        const previous = last.at(-1);
        if (
          previous?.ty === 'is' &&
          op.ty === 'is' &&
          op.ibi === previous.ibi + previous.s.length
        ) {
          last[last.length - 1] = { ...previous, s: previous.s + op.s };
        } else {
          last.push(op);
        }
      }
    } else {
      this.#pending.push([...ops]);
    }
    this.#update();
    if (!this.#saveTimer)
      this.#saveTimer = window.setTimeout(() => void this.#save(), SAVE_DELAY_MS);
  }

  /** Sends the unsaved changes (unless a save is under way, or waiting to catch up). */
  async #save() {
    clearTimeout(this.#saveTimer);
    this.#saveTimer = 0;
    if (this.#saving || this.#pending.length === 0 || this.#revision < this.#waitFor) return;
    this.#saving = true;
    const bundles = this.#pending.slice(0, MAX_BUNDLES);
    this.#sent = bundles.length;
    let retry = false;
    try {
      const { data } = await api.post<{ revisions: number[] }>(this.#url('/save'), {
        sessionId: this.sessionId,
        baseRevision: this.#revision,
        bundles,
      });
      // The event stream may have told us first (then these are already acknowledged).
      for (const revision of data.revisions) this.#acknowledge(revision);
      this.#retries = 0;
      this.#failed = false;
    } catch (error) {
      if (isAxiosError<{ revision: number }>(error) && error.response?.status === 409) {
        // Someone saved first: their changes arrive on the event stream, then ours go again.
        this.#waitFor = error.response.data.revision;
      } else {
        this.#failed = true;
        retry = true;
      }
    } finally {
      this.#saving = false;
      this.#sent = 0;
    }
    this.#update();
    if (retry) {
      const delay = RETRY_MS[Math.min(this.#retries++, RETRY_MS.length - 1)];
      this.#saveTimer = window.setTimeout(() => void this.#save(), delay);
    } else if (this.#pending.length > 0) {
      void this.#save();
    } else {
      void this.#saveSnapshot(this.#closing);
    }
  }

  /** One of this session's bundles was saved as `revision`: it's the oldest unsaved one. */
  #acknowledge(revision: number) {
    if (revision <= this.#revision) return;
    this.#revision = revision;
    this.#pending.shift();
    if (this.#sent > 0) this.#sent--;
  }

  /** Uploads the document as of the last revision, so loading it doesn't replay every change. */
  async #saveSnapshot(force: boolean) {
    if (this.#pending.length > 0 || this.#saving) return;
    if (this.#revision <= this.#snapshotRevision) {
      // Nothing new to keep, but one without a picture yet gets one.
      if (force && !this.#hasThumbnail) await this.#saveThumbnail().catch(() => {});
      return;
    }
    const due =
      this.#revision - this.#snapshotRevision >= SNAPSHOT_REVISIONS ||
      Date.now() - this.#snapshotAt >= SNAPSHOT_MS;
    if (!force && !due) return;
    const revision = this.#revision;
    this.#snapshotRevision = revision;
    this.#snapshotAt = Date.now();
    try {
      await api.put(this.#url('/snapshot'), {
        revision,
        snapshot: this.editor.model.toSnapshot(),
      });
      await this.#saveThumbnail();
    } catch {
      // Another session or a later save will upload one.
    }
  }

  /** Uploads a picture of the first page, for the document's card on the home page. */
  async #saveThumbnail() {
    this.#hasThumbnail = true;
    const image = await firstPageThumbnail(this.editor.layout, THUMBNAIL_WIDTH);
    if (!image) return;
    await api.put(this.#url('/thumbnail'), image, { headers: { 'Content-Type': 'image/png' } });
  }

  // ---------------------------------------------------------------------------------------------
  // Others' changes and presence

  #connect() {
    this.#events?.close();
    clearTimeout(this.#reconnectTimer);
    const query = new URLSearchParams({
      sessionId: this.sessionId,
      since: String(this.#revision),
    });
    const events = new EventSource(
      `${import.meta.env.VITE_API_URL}${this.#url('/events')}?${query}`,
      { withCredentials: true },
    );
    this.#events = events;
    const on = (type: string, handle: (data: never) => void) =>
      events.addEventListener(type, (event) => handle(JSON.parse(event.data as string) as never));
    events.addEventListener('open', () => {
      this.#connected = true;
      this.#sentSelection = '';
      this.#update();
      this.#selectionChanged();
      void this.#save();
    });
    events.addEventListener('error', () => {
      this.#connected = false;
      this.#update();
      // The browser retries by itself unless the server refused; then start over in a while.
      if (events.readyState === EventSource.CLOSED) {
        this.#reconnectTimer = window.setTimeout(() => this.#connect(), RETRY_MS[2]);
      }
    });
    on('changes', (changes: SavedChanges) => this.#receive(changes));
    on('presence', ({ sessions }: { sessions: { sessionId: string; user: User }[] }) => {
      for (const { sessionId } of this.#state.collaborators) {
        this.editor.setCollaborator(sessionId, null);
      }
      this.#setCollaborators(sessions);
    });
    on('join', ({ sessionId, user }: { sessionId: string; user: User }) => {
      const others = this.#state.collaborators.filter((c) => c.sessionId !== sessionId);
      this.#setCollaborators([...others, { sessionId, user }]);
      // Show the newcomer where we are.
      this.#sentSelection = '';
      this.#selectionChanged();
    });
    on('leave', ({ sessionId }: { sessionId: string }) => {
      this.editor.setCollaborator(sessionId, null);
      this.#setCollaborators(this.#state.collaborators.filter((c) => c.sessionId !== sessionId));
    });
    on(
      'selection',
      ({
        sessionId,
        user,
        selection,
      }: {
        sessionId: string;
        user: User;
        selection: PresenceSelection | null;
      }) => this.#receiveSelection(sessionId, user, selection),
    );
    on('title', ({ title }: { title: string }) => this.#setState({ title }));
  }

  /** A saved revision from the event stream: ours (now saved) or someone else's to apply. */
  #receive(changes: SavedChanges) {
    if (changes.revision <= this.#revision) return;
    if (changes.sessionId === this.sessionId) {
      this.#acknowledge(changes.revision);
    } else {
      // Theirs goes past ours (ours keep priority), and ours past theirs (see the class comment).
      let remote = changes.ops;
      this.#pending = this.#pending.map((bundle) => {
        const [local, remoteAfter] = transformLists(bundle, remote, true);
        remote = remoteAfter;
        return local;
      });
      this.editor.applyRemote(remote, changes.sessionId);
      this.#revision = changes.revision;
    }
    this.#update();
    if (this.#waitFor && this.#revision >= this.#waitFor) {
      this.#waitFor = 0;
      void this.#save();
    }
  }

  /**
   * Someone's selection. Made on the revision we have, it doesn't include our unsaved changes, so
   * it's moved past them.
   */
  #receiveSelection(sessionId: string, user: User, selection: PresenceSelection | null) {
    const known = this.#state.collaborators.some((c) => c.sessionId === sessionId);
    if (!known) this.#setCollaborators([...this.#state.collaborators, { sessionId, user }]);
    const color = this.#state.collaborators.find((c) => c.sessionId === sessionId)?.color;
    if (!selection || !color) {
      this.editor.setCollaborator(sessionId, null);
      return;
    }
    let { anchor, focus } = selection;
    if (selection.revision === this.#revision) {
      for (const op of this.#pending.flat()) {
        anchor = transformPosition(anchor, op);
        focus = transformPosition(focus, op);
      }
    }
    this.editor.setCollaborator(sessionId, { name: user.name, color, anchor, focus });
  }

  /** Shows others where this session has selected (sent shortly, if it changed). */
  #selectionChanged() {
    if (!this.#presenceTimer) {
      this.#presenceTimer = window.setTimeout(() => this.#sendSelection(), PRESENCE_MS);
    }
  }

  #sendSelection() {
    this.#presenceTimer = 0;
    const { anchor, focus } = this.editor.selection;
    const key = `${anchor},${focus}`;
    if (!this.#connected || key === this.#sentSelection) return;
    this.#sentSelection = key;
    // Positions in this session's document: the revision it has, and its unsaved changes (others
    // don't move it past those when they arrive, see Editor.applyRemote).
    const selection: PresenceSelection = { anchor, focus, revision: this.#revision };
    api.post(this.#url('/presence'), { sessionId: this.sessionId, selection }).catch(() => {
      this.#sentSelection = '';
    });
  }

  /** Gives each collaborator a colour, keeping the ones they have and not repeating while possible. */
  #setCollaborators(list: Omit<Collaborator, 'color'>[]) {
    const used = new Set<string>();
    const collaborators = list.map((c) => {
      const existing = this.#state.collaborators.find((o) => o.sessionId === c.sessionId)?.color;
      let color = existing;
      if (!color) {
        const start = colorIndex(c.sessionId);
        const order = PERSON_COLORS.map(
          (_, i) => PERSON_COLORS[(start + i) % PERSON_COLORS.length],
        );
        color = order.find((candidate) => !used.has(candidate)) ?? order[0];
      }
      used.add(color);
      return { ...c, color };
    });
    this.#setState({ collaborators });
  }

  // ---------------------------------------------------------------------------------------------

  #onVisibilityChange = () => {
    // Leaving the tab is a good moment to save a snapshot.
    if (document.visibilityState === 'hidden') void this.#saveSnapshot(true);
  };

  #onBeforeUnload = (event: BeforeUnloadEvent) => {
    // Docs asks before leaving with changes not yet saved (§7.2).
    if (this.#pending.length > 0) {
      event.preventDefault();
      return;
    }
    this.#leaving = true;
    // Still here after a while (the page wasn't left after all): show the connection again.
    clearTimeout(this.#leavingTimer);
    this.#leavingTimer = window.setTimeout(() => {
      this.#leaving = false;
      this.#update();
    }, LEAVING_MS);
  };

  #url(path: string): string {
    return `/api/documents/${encodeURIComponent(this.documentId)}${path}`;
  }

  #update() {
    const status: SaveStatus =
      (!this.#connected && !this.#leaving) || this.#failed
        ? 'offline'
        : this.#pending.length > 0
          ? 'saving'
          : 'saved';
    if (status === this.#state.status) {
      for (const listener of this.#listeners) listener();
    } else if (status === 'saved' && this.#state.status === 'saving') {
      this.#setState({ status, savedAt: Date.now() });
    } else this.#setState({ status });
  }

  #setState(patch: Partial<SyncState>) {
    this.#state = { ...this.#state, ...patch };
    for (const listener of this.#listeners) listener();
  }
}
