import { randomBytes } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';

import { most } from './access.js';
import type { Access, Role } from './access.js';

export interface SpreadsheetSummary {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  /** When its thumbnail (a picture for its card on the home page) was saved, if it has one. */
  thumbnailAt: number | null;
}

/** A spreadsheet on someone's home page: what they may do with it, and whose it is. */
export interface ListedSpreadsheet extends SpreadsheetSummary {
  access: Access;
  ownerName: string | null;
}

/** Who a spreadsheet is shared with (Share), and what anyone with its link may do. */
export interface Sharing {
  owner: { name: string; email: string } | null;
  /** Null: only the people it's shared with ("Restricted"). */
  link: Role | null;
  /** By email; `name` is their account's, once they have one. */
  people: { email: string; name: string | null; role: Role }[];
}

export interface Spreadsheet extends SpreadsheetSummary {
  /** The account it belongs to (null for one made before there were accounts). */
  ownerId: string | null;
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
  CREATE TABLE IF NOT EXISTS shares (
    spreadsheet_id TEXT NOT NULL REFERENCES spreadsheets(id) ON DELETE CASCADE,
    email TEXT NOT NULL COLLATE NOCASE,
    role TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (spreadsheet_id, email)
  );
  CREATE INDEX IF NOT EXISTS shares_by_email ON shares (email);
  CREATE TABLE IF NOT EXISTS visits (
    spreadsheet_id TEXT NOT NULL REFERENCES spreadsheets(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL,
    opened_at INTEGER NOT NULL,
    PRIMARY KEY (spreadsheet_id, user_id)
  );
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
 * Each belongs to the account that made it, which can share it with people (by email) and with
 * anyone who has its link.
 */
export class SpreadsheetStore {
  readonly #db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.#db = db;
    this.#db.exec(SCHEMA);
    // Spreadsheets made before there were accounts have no owner.
    const columns = this.#db.prepare('PRAGMA table_info(spreadsheets)').all() as { name: string }[];
    if (!columns.some((column) => column.name === 'owner_id')) {
      this.#db.exec('ALTER TABLE spreadsheets ADD COLUMN owner_id TEXT REFERENCES users(id)');
    }
    // What anyone with the link may do (null: no one but those it's shared with).
    if (!columns.some((column) => column.name === 'link_role')) {
      this.#db.exec('ALTER TABLE spreadsheets ADD COLUMN link_role TEXT');
    }
    this.#db.exec(
      'CREATE INDEX IF NOT EXISTS spreadsheets_by_owner ON spreadsheets (owner_id, updated_at)',
    );
  }

  close() {
    this.#db.close();
  }

  /**
   * The spreadsheets on someone's home page, latest first: their own, those shared with them, and
   * those they've opened by a link that still lets them in.
   */
  list(user: { id: string; email: string }): ListedSpreadsheet[] {
    const rows = this.#db
      .prepare(
        `SELECT ${SUMMARY_COLUMNS}, s.owner_id AS ownerId, o.name AS ownerName,
                s.link_role AS linkRole, sh.role AS shareRole
         FROM spreadsheets s
         LEFT JOIN thumbnails t ON t.spreadsheet_id = s.id
         LEFT JOIN users o ON o.id = s.owner_id
         LEFT JOIN shares sh ON sh.spreadsheet_id = s.id AND sh.email = ?
         LEFT JOIN visits v ON v.spreadsheet_id = s.id AND v.user_id = ?
         WHERE s.owner_id = ? OR sh.role IS NOT NULL
            OR (v.user_id IS NOT NULL AND s.link_role IS NOT NULL)
         ORDER BY s.updated_at DESC`,
      )
      .all(user.email, user.id, user.id) as unknown as (SpreadsheetSummary & {
      ownerId: string | null;
      ownerName: string | null;
      linkRole: Role | null;
      shareRole: Role | null;
    })[];
    return rows.map(({ ownerId, linkRole, shareRole, ...summary }) => ({
      ...summary,
      access: ownerId === user.id ? 'owner' : (most(shareRole, linkRole) ?? 'viewer'),
    }));
  }

  /**
   * Someone's access to a spreadsheet: owning it, the role it's shared with them with (by email),
   * or what anyone with the link may do, whichever is most; null for none (or no such spreadsheet).
   */
  access(id: string, user: { id: string; email: string }): Access | null {
    const row = this.#db
      .prepare(
        `SELECT s.owner_id AS ownerId, s.link_role AS linkRole, sh.role AS shareRole
         FROM spreadsheets s
         LEFT JOIN shares sh ON sh.spreadsheet_id = s.id AND sh.email = ?
         WHERE s.id = ?`,
      )
      .get(user.email, id) as
      { ownerId: string | null; linkRole: Role | null; shareRole: Role | null } | undefined;
    if (!row) return null;
    return row.ownerId === user.id ? 'owner' : most(row.shareRole, row.linkRole);
  }

  sharing(id: string): Sharing {
    const row = this.#db
      .prepare(
        `SELECT s.link_role AS link, o.name AS ownerName, o.email AS ownerEmail
         FROM spreadsheets s LEFT JOIN users o ON o.id = s.owner_id WHERE s.id = ?`,
      )
      .get(id) as { link: Role | null; ownerName: string | null; ownerEmail: string | null };
    const people = this.#db
      .prepare(
        `SELECT sh.email, u.name, sh.role FROM shares sh LEFT JOIN users u ON u.email = sh.email
         WHERE sh.spreadsheet_id = ? ORDER BY sh.created_at`,
      )
      .all(id) as unknown as Sharing['people'];
    const owner =
      row.ownerName !== null && row.ownerEmail !== null
        ? { name: row.ownerName, email: row.ownerEmail }
        : null;
    return { owner, link: row.link, people };
  }

  /** Shares a spreadsheet with someone (by email), or changes what they may do. */
  share(id: string, email: string, role: Role) {
    this.#db
      .prepare(
        `INSERT INTO shares (spreadsheet_id, email, role, created_at) VALUES (?, ?, ?, ?)
         ON CONFLICT (spreadsheet_id, email) DO UPDATE SET role = excluded.role`,
      )
      .run(id, email, role, Date.now());
  }

  /** Stops sharing a spreadsheet with someone; false if it wasn't shared with them. */
  unshare(id: string, email: string): boolean {
    return (
      this.#db.prepare('DELETE FROM shares WHERE spreadsheet_id = ? AND email = ?').run(id, email)
        .changes > 0
    );
  }

  /** What anyone with the link may do (null: only the people it's shared with). */
  setLinkRole(id: string, role: Role | null) {
    this.#db.prepare('UPDATE spreadsheets SET link_role = ? WHERE id = ?').run(role, id);
  }

  /** Someone opened a spreadsheet: one they opened by its link stays on their home page. */
  visit(id: string, userId: string) {
    this.#db
      .prepare(
        `INSERT INTO visits (spreadsheet_id, user_id, opened_at) VALUES (?, ?, ?)
         ON CONFLICT (spreadsheet_id, user_id) DO UPDATE SET opened_at = excluded.opened_at`,
      )
      .run(id, userId, Date.now());
  }

  create(title: string, ownerId: string): SpreadsheetSummary {
    const now = Date.now();
    // Like Sheets' ids: long, random and URL-safe.
    const id = randomBytes(24).toString('base64url');
    this.#db
      .prepare(
        'INSERT INTO spreadsheets (id, title, created_at, updated_at, owner_id) VALUES (?, ?, ?, ?, ?)',
      )
      .run(id, title, now, now, ownerId);
    return { id, title, createdAt: now, updatedAt: now, thumbnailAt: null };
  }

  /** Gives an account the spreadsheets made before there were accounts. */
  claimUnowned(ownerId: string) {
    this.#db.prepare('UPDATE spreadsheets SET owner_id = ? WHERE owner_id IS NULL').run(ownerId);
  }

  get(id: string): Spreadsheet | undefined {
    return this.#db
      .prepare(
        `SELECT ${SUMMARY_COLUMNS}, s.owner_id AS ownerId, s.revision, s.snapshot,
                s.snapshot_revision AS snapshotRevision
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
