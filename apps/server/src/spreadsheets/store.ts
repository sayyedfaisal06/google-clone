import { randomBytes } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export interface SpreadsheetSummary {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  /** When its thumbnail (a picture for its card on the home page) was saved, if it has one. */
  thumbnailAt: number | null;
}

export interface Spreadsheet extends SpreadsheetSummary {
  /** The latest revision: each saved bundle of edits gets the next one. */
  revision: number;
  /** The document at `snapshotRevision` (JSON text, as the client sent it), or null if none yet. */
  snapshot: string | null;
  snapshotRevision: number;
}

/** A saved bundle of edits (the client's own wire format, stored as JSON text). */
export interface Operation {
  revision: number;
  sessionId: string;
  userId: string;
  userName: string;
  ops: string;
  createdAt: number;
}

export interface VersionSummary {
  id: number;
  revision: number;
  name: string | null;
  userName: string;
  createdAt: number;
}

/** How long after an automatic version another one is kept (named ones are always kept). */
const AUTO_VERSION_INTERVAL_MS = 10 * 60 * 1000;

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS spreadsheets (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    revision INTEGER NOT NULL DEFAULT 0,
    snapshot TEXT,
    snapshot_revision INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE IF NOT EXISTS operations (
    spreadsheet_id TEXT NOT NULL REFERENCES spreadsheets(id) ON DELETE CASCADE,
    revision INTEGER NOT NULL,
    session_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    user_name TEXT NOT NULL,
    ops TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (spreadsheet_id, revision)
  );
  CREATE TABLE IF NOT EXISTS versions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    spreadsheet_id TEXT NOT NULL REFERENCES spreadsheets(id) ON DELETE CASCADE,
    revision INTEGER NOT NULL,
    name TEXT,
    user_name TEXT NOT NULL,
    snapshot TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS versions_by_spreadsheet ON versions (spreadsheet_id, created_at);
  CREATE TABLE IF NOT EXISTS thumbnails (
    spreadsheet_id TEXT PRIMARY KEY REFERENCES spreadsheets(id) ON DELETE CASCADE,
    image BLOB NOT NULL,
    updated_at INTEGER NOT NULL
  );
`;

/** The summary columns, from `spreadsheets s LEFT JOIN thumbnails t`. */
const SUMMARY_COLUMNS = `s.id, s.title, s.created_at AS createdAt, s.updated_at AS updatedAt,
  t.updated_at AS thumbnailAt`;

/**
 * Spreadsheets, their edit history and versions, in SQLite (node:sqlite). The server doesn't read
 * documents: it orders the clients' edits into revisions, and keeps the snapshots they upload.
 */
export class SpreadsheetStore {
  readonly #db: DatabaseSync;

  constructor(path: string) {
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
    this.#db = new DatabaseSync(path);
    this.#db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
    this.#db.exec(SCHEMA);
  }

  close() {
    this.#db.close();
  }

  list(): SpreadsheetSummary[] {
    return this.#db
      .prepare(
        `SELECT ${SUMMARY_COLUMNS}
         FROM spreadsheets s LEFT JOIN thumbnails t ON t.spreadsheet_id = s.id
         ORDER BY s.updated_at DESC`,
      )
      .all() as unknown as SpreadsheetSummary[];
  }

  create(title: string): SpreadsheetSummary {
    const now = Date.now();
    // Like Sheets' ids: long, random and URL-safe.
    const id = randomBytes(24).toString('base64url');
    this.#db
      .prepare('INSERT INTO spreadsheets (id, title, created_at, updated_at) VALUES (?, ?, ?, ?)')
      .run(id, title, now, now);
    return { id, title, createdAt: now, updatedAt: now, thumbnailAt: null };
  }

  get(id: string): Spreadsheet | undefined {
    return this.#db
      .prepare(
        `SELECT ${SUMMARY_COLUMNS}, s.revision, s.snapshot, s.snapshot_revision AS snapshotRevision
         FROM spreadsheets s LEFT JOIN thumbnails t ON t.spreadsheet_id = s.id
         WHERE s.id = ?`,
      )
      .get(id) as unknown as Spreadsheet | undefined;
  }

  rename(id: string, title: string): boolean {
    return (
      this.#db
        .prepare('UPDATE spreadsheets SET title = ?, updated_at = ? WHERE id = ?')
        .run(title, Date.now(), id).changes > 0
    );
  }

  /** Keeps a spreadsheet's thumbnail (a PNG the client draws), replacing any before. */
  saveThumbnail(id: string, image: Uint8Array): boolean {
    if (!this.get(id)) return false;
    this.#db
      .prepare(
        `INSERT INTO thumbnails (spreadsheet_id, image, updated_at) VALUES (?, ?, ?)
         ON CONFLICT (spreadsheet_id) DO UPDATE SET image = excluded.image, updated_at = excluded.updated_at`,
      )
      .run(id, image, Date.now());
    return true;
  }

  thumbnail(id: string): Uint8Array | undefined {
    const row = this.#db
      .prepare('SELECT image FROM thumbnails WHERE spreadsheet_id = ?')
      .get(id) as { image: Uint8Array } | undefined;
    return row?.image;
  }

  remove(id: string): boolean {
    return this.#db.prepare('DELETE FROM spreadsheets WHERE id = ?').run(id).changes > 0;
  }

  /** Edits saved after `revision`, in order. */
  operationsSince(id: string, revision: number): Operation[] {
    return this.#db
      .prepare(
        `SELECT revision, session_id AS sessionId, user_id AS userId, user_name AS userName, ops,
                created_at AS createdAt
         FROM operations WHERE spreadsheet_id = ? AND revision > ? ORDER BY revision`,
      )
      .all(id, revision) as unknown as Operation[];
  }

  /**
   * Saves bundles of edits made on top of `baseRevision`, one revision each. If anyone saved since
   * (`baseRevision` isn't the latest), nothing is saved: the client must catch up and rebase.
   */
  append(
    id: string,
    baseRevision: number,
    bundles: string[],
    author: { sessionId: string; userId: string; userName: string },
  ): { revisions: Operation[] } | { conflict: number } | undefined {
    const spreadsheet = this.get(id);
    if (!spreadsheet) return undefined;
    if (baseRevision !== spreadsheet.revision) return { conflict: spreadsheet.revision };
    const now = Date.now();
    const insert = this.#db.prepare(
      `INSERT INTO operations (spreadsheet_id, revision, session_id, user_id, user_name, ops, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    );
    const revisions: Operation[] = [];
    this.#db.exec('BEGIN');
    try {
      bundles.forEach((ops, i) => {
        const revision = baseRevision + i + 1;
        insert.run(id, revision, author.sessionId, author.userId, author.userName, ops, now);
        revisions.push({ revision, ...author, ops, createdAt: now });
      });
      this.#db
        .prepare('UPDATE spreadsheets SET revision = ?, updated_at = ? WHERE id = ?')
        .run(baseRevision + bundles.length, now, id);
      this.#db.exec('COMMIT');
    } catch (error) {
      this.#db.exec('ROLLBACK');
      throw error;
    }
    return { revisions };
  }

  /**
   * Keeps a snapshot of the document at `revision` (newer than the one kept, and saved), so loading
   * replays fewer edits; now and then it's also kept as a version for the version history.
   */
  saveSnapshot(id: string, revision: number, snapshot: string, userName: string): boolean {
    const spreadsheet = this.get(id);
    if (
      !spreadsheet ||
      revision <= spreadsheet.snapshotRevision ||
      revision > spreadsheet.revision
    ) {
      return false;
    }
    this.#db
      .prepare('UPDATE spreadsheets SET snapshot = ?, snapshot_revision = ? WHERE id = ?')
      .run(snapshot, revision, id);
    const last = this.#db
      .prepare(
        'SELECT MAX(created_at) AS at FROM versions WHERE spreadsheet_id = ? AND name IS NULL',
      )
      .get(id) as { at: number | null };
    if (!last.at || Date.now() - last.at >= AUTO_VERSION_INTERVAL_MS) {
      this.addVersion(id, revision, null, snapshot, userName);
    }
    return true;
  }

  listVersions(id: string): VersionSummary[] {
    return this.#db
      .prepare(
        `SELECT id, revision, name, user_name AS userName, created_at AS createdAt
         FROM versions WHERE spreadsheet_id = ? ORDER BY created_at DESC, id DESC`,
      )
      .all(id) as unknown as VersionSummary[];
  }

  addVersion(
    id: string,
    revision: number,
    name: string | null,
    snapshot: string,
    userName: string,
  ): VersionSummary {
    const now = Date.now();
    const result = this.#db
      .prepare(
        `INSERT INTO versions (spreadsheet_id, revision, name, user_name, snapshot, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(id, revision, name, userName, snapshot, now);
    return { id: Number(result.lastInsertRowid), revision, name, userName, createdAt: now };
  }

  versionSnapshot(id: string, versionId: number): string | undefined {
    const row = this.#db
      .prepare('SELECT snapshot FROM versions WHERE spreadsheet_id = ? AND id = ?')
      .get(id, versionId) as { snapshot: string } | undefined;
    return row?.snapshot;
  }
}
