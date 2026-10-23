import { isAxiosError } from 'axios';
import { api } from '@spreedsheet-ai/ui/api';
import { colorIndex, PERSON_COLORS } from '@spreedsheet-ai/ui/user';
import type { User } from '@spreedsheet-ai/ui/user';

import { rebase } from '../components/grid/rebase.ts';
import { sheetThumbnail } from '../components/grid/thumbnail.ts';
import type { CellRange } from '../components/grid/selection.ts';
import type { WireOp } from '../components/grid/wire.ts';
import { Workbook } from '../components/grid/workbook.ts';
import { renameSpreadsheet } from './spreadsheets.ts';
import type { Access, LoadedSpreadsheet, SavedChanges, VersionSummary } from './spreadsheets.ts';

/** Changes made within this long of each other are saved together. */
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

/** Where someone has selected: the sheet (gid), the active cell (or its merge) and the range. */
export interface PresenceSelection {
  sheet: number;
  active: CellRange;
  range: CellRange;
}

/** Someone else with the spreadsheet open (one per browser tab). */
export interface Collaborator {
  sessionId: string;
  user: User;
  color: string;
  selection: PresenceSelection | null;
}

/** "All changes saved", "Saving…", or offline (not connected, or saving failed). */
export type SaveStatus = 'saved' | 'saving' | 'offline';

export interface SyncState {
  title: string;
  status: SaveStatus;
  /** When changes were last all saved (after saving some), for "All changes saved". */
  savedAt: number | null;
  collaborators: readonly Collaborator[];
}

/** One change made here (one revision once saved), and the ops that take it back. */
interface Bundle {
  ops: WireOp[];
  inverse: WireOp[];
}

/**
 * Keeps a workbook in step with the server and everyone else who has it open, as Sheets does with
 * /save and /bind (see docs/GOOGLE_SHEETS_DATA_SYNC.md).
 *
 * Changes made here are applied at once and saved in the background, in order, one save at a time;
 * the server orders everyone's saves into revisions and streams them to the other sessions. When
 * someone else's change arrives before ours are saved, ours are taken back, theirs applied, and
 * ours applied again on top, rewritten to follow theirs (rebase.ts); a save sent meanwhile is
 * refused (it was based on an older revision) and sent again. So every session ends up with the
 * same workbook: the server's revisions in order.
 */
export class SyncClient {
  readonly workbook: Workbook;
  readonly spreadsheetId: string;
  /** This tab (the same person may have it open in several). */
  readonly sessionId = crypto.randomUUID();
  /** What the signed-in account may do with the spreadsheet (the workbook enforces it). */
  readonly access: Access;
  #user: User;
  /** The last revision applied here. */
  #revision: number;
  #snapshotRevision: number;
  #snapshotAt = Date.now();
  /** The spreadsheet has a picture for its card on the home page (see #saveThumbnail). */
  #hasThumbnail: boolean;
  /** Stopped: a snapshot (and picture) is saved once changes are, for the home page. */
  #closing = false;
  /** Changes made here not yet saved, oldest first. */
  #pending: Bundle[] = [];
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
  #selection: PresenceSelection | null = null;
  #sentSelection = '';
  #presenceTimer = 0;
  #state: SyncState;
  readonly #listeners = new Set<() => void>();

  constructor(loaded: LoadedSpreadsheet, user: User) {
    this.spreadsheetId = loaded.id;
    this.#user = user;
    this.workbook = loaded.snapshot ? Workbook.fromSnapshot(loaded.snapshot) : new Workbook();
    for (const changes of loaded.operations) this.workbook.applyRemote(changes.ops);
    this.access = loaded.access;
    this.workbook.access = loaded.access === 'owner' ? 'editor' : loaded.access;
    this.#revision = loaded.revision;
    this.#snapshotRevision = loaded.snapshotRevision;
    this.#hasThumbnail = loaded.thumbnailAt !== null;
    this.#state = { title: loaded.title, status: 'saved', savedAt: null, collaborators: [] };
  }

  /** Starts saving changes and listening for others'. */
  start() {
    this.#closing = false;
    this.workbook.onOps = (ops, inverse) => this.#queue(ops, inverse);
    this.#connect();
    document.addEventListener('visibilitychange', this.#onVisibilityChange);
    window.addEventListener('beforeunload', this.#onBeforeUnload);
  }

  stop() {
    this.workbook.onOps = null;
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

  /** Renames the spreadsheet, for everyone. */
  async rename(title: string) {
    const trimmed = title.trim();
    if (!trimmed || trimmed === this.#state.title) return;
    const before = this.#state.title;
    this.#setState({ title: trimmed });
    try {
      await renameSpreadsheet(this.spreadsheetId, trimmed);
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

  /** Shows others where this session has selected (sent shortly, if it changed). */
  setSelection(selection: PresenceSelection | null) {
    this.#selection = selection;
    if (!this.#presenceTimer) {
      this.#presenceTimer = window.setTimeout(() => this.#sendSelection(), PRESENCE_MS);
    }
  }

  /** Names the current version (File > Version history > Name current version), once it's saved. */
  async nameVersion(name: string): Promise<VersionSummary> {
    await this.#whenSaved();
    const { data } = await api.post<VersionSummary>(this.#url('/versions'), {
      revision: this.#revision,
      name,
      snapshot: this.workbook.toSnapshot(),
    });
    return data;
  }

  // ---------------------------------------------------------------------------------------------
  // Saving

  #queue(ops: WireOp[], inverse: WireOp[]) {
    if (ops.length === 0) return;
    this.#pending.push({ ops, inverse });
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
    const bundles = this.#pending.slice(0, MAX_BUNDLES).map((bundle) => bundle.ops);
    let retry = false;
    try {
      const { data } = await api.post<{ revisions: number[] }>(this.#url('/save'), {
        sessionId: this.sessionId,
        baseRevision: this.#revision,
        bundles,
      });
      // The event stream may have told us first (then these are already applied).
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

  /** One of this session's changes was saved as `revision`: it's the oldest unsaved one. */
  #acknowledge(revision: number) {
    if (revision <= this.#revision) return;
    this.#revision = revision;
    this.#pending.shift();
  }

  /** Uploads the workbook as of the last revision, so loading it doesn't replay every change. */
  async #saveSnapshot(force: boolean) {
    // Only those who can edit keep snapshots and pictures.
    if (!this.workbook.canEdit || this.#pending.length > 0 || this.#saving) return;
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
        snapshot: this.workbook.toSnapshot(),
      });
      await this.#saveThumbnail();
    } catch {
      // Another session or a later save will upload one.
    }
  }

  /** Uploads a picture of the first sheet, for the spreadsheet's card on the home page. */
  async #saveThumbnail() {
    this.#hasThumbnail = true;
    const image = await sheetThumbnail(this.workbook.sheets[0]);
    if (!image) return;
    await api.put(this.#url('/thumbnail'), image, { headers: { 'Content-Type': 'image/png' } });
  }

  /** Resolves once everything changed here is saved. */
  #whenSaved(): Promise<void> {
    if (this.#pending.length === 0) return Promise.resolve();
    return new Promise((resolve) => {
      const unsubscribe = this.subscribe(() => {
        if (this.#pending.length > 0) return;
        unsubscribe();
        resolve();
      });
      void this.#save();
    });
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
      if (this.#selection) this.setSelection(this.#selection);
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
      this.#setCollaborators(sessions.map((s) => ({ ...s, selection: null })));
    });
    on('join', ({ sessionId, user }: { sessionId: string; user: User }) => {
      const others = this.#state.collaborators.filter((c) => c.sessionId !== sessionId);
      this.#setCollaborators([...others, { sessionId, user, selection: null }]);
      // Show the newcomer where we are.
      this.#sentSelection = '';
      if (this.#selection) this.setSelection(this.#selection);
    });
    on('leave', ({ sessionId }: { sessionId: string }) => {
      this.#setCollaborators(this.#state.collaborators.filter((c) => c.sessionId !== sessionId));
    });
    on('selection', ({ sessionId, user, selection }: Omit<Collaborator, 'color'>) => {
      const { collaborators } = this.#state;
      this.#setCollaborators(
        collaborators.some((c) => c.sessionId === sessionId)
          ? collaborators.map((c) => (c.sessionId === sessionId ? { ...c, user, selection } : c))
          : [...collaborators, { sessionId, user, selection }],
      );
    });
    on('title', ({ title }: { title: string }) => this.#setState({ title }));
    // The spreadsheet's sharing changed: with other access (or none), the page opens it afresh.
    on('access', ({ access }: { access: Access | null }) => {
      if (access === this.access) return;
      this.#leaving = true;
      window.location.reload();
    });
  }

  /** A saved revision from the event stream: ours (now saved) or someone else's to apply. */
  #receive(changes: SavedChanges) {
    if (changes.revision <= this.#revision) return;
    if (changes.sessionId === this.sessionId) {
      this.#acknowledge(changes.revision);
    } else {
      this.#applyRemote(changes.ops);
      this.#revision = changes.revision;
    }
    this.#update();
    if (this.#waitFor && this.#revision >= this.#waitFor) {
      this.#waitFor = 0;
      void this.#save();
    }
  }

  /** Applies someone else's change under this session's unsaved ones (see the class comment). */
  #applyRemote(ops: WireOp[]) {
    const { workbook } = this;
    if (this.#pending.length === 0) {
      workbook.applyOps(ops, true);
      return;
    }
    for (const bundle of [...this.#pending].reverse()) workbook.applyOps(bundle.inverse, false);
    let bundles = this.#pending.map((bundle) => bundle.ops);
    for (const op of ops) {
      bundles = rebase(bundles, op, new Map(workbook.sheets.map((s) => [s.gid, s.name])));
      workbook.applyOps([op], true);
    }
    this.#pending = bundles.map((bundle) => ({
      ops: bundle,
      inverse: workbook.applyOps(bundle, false),
    }));
  }

  #sendSelection() {
    this.#presenceTimer = 0;
    const selection = this.#selection;
    const key = JSON.stringify(selection);
    if (!this.#connected || key === this.#sentSelection) return;
    this.#sentSelection = key;
    api
      .post(this.#url('/presence'), {
        sessionId: this.sessionId,
        selection,
      })
      .catch(() => {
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
    // Leaving the tab is a good moment to save a snapshot (and a version, if one is due).
    if (document.visibilityState === 'hidden') void this.#saveSnapshot(true);
  };

  #onBeforeUnload = (event: BeforeUnloadEvent) => {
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
    return `/api/spreadsheets/${encodeURIComponent(this.spreadsheetId)}${path}`;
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
