import { randomBytes } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';

export interface DocumentSummary {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  /** When its thumbnail (a picture of its first page, for the home page) was saved, if it has one. */
  thumbnailAt: number | null;
}

export interface Document extends DocumentSummary {
  /** The account it belongs to. */
  ownerId: string;
  /** The latest revision: each saved bundle of edits gets the next one. */
  revision: number;
  /** The document at `snapshotRevision` (JSON text, as the client sent it), or null if none yet. */
  snapshot: string | null;
  snapshotRevision: number;
}

/** A saved bundle of edits (the client's mutations, stored as JSON text). */
export interface DocumentOperation {
  revision: number;
  sessionId: string;
  userId: string;
  userName: string;
  ops: string;
  createdAt: number;
}

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS documents (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    owner_id TEXT NOT NULL REFERENCES users(id),
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    revision INTEGER NOT NULL DEFAULT 0,
    snapshot TEXT,
    snapshot_revision INTEGER NOT NULL DEFAULT 0
  );
  CREATE INDEX IF NOT EXISTS documents_by_owner ON documents (owner_id, updated_at);
  CREATE TABLE IF NOT EXISTS document_operations (
    document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
    revision INTEGER NOT NULL,
    session_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    user_name TEXT NOT NULL,
    ops TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (document_id, revision)
  );
  CREATE TABLE IF NOT EXISTS document_thumbnails (
    document_id TEXT PRIMARY KEY REFERENCES documents(id) ON DELETE CASCADE,
    image BLOB NOT NULL,
    updated_at INTEGER NOT NULL
  );
`;

/** The summary columns, from `documents d LEFT JOIN document_thumbnails t`. */
const SUMMARY_COLUMNS = `d.id, d.title, d.created_at AS createdAt, d.updated_at AS updatedAt,
  t.updated_at AS thumbnailAt`;

/**
 * Documents and their edit history, in SQLite (node:sqlite), as the spreadsheets are kept. The
 * server doesn't read documents: it orders the clients' mutations into revisions (as Docs' /save
 * does) and keeps the snapshots they upload. Each belongs to the account that made it.
 */
export class DocumentStore {
  readonly #db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.#db = db;
    this.#db.exec(SCHEMA);
  }

  /** Someone's documents, latest first. */
  list(ownerId: string): DocumentSummary[] {
    return this.#db
      .prepare(
        `SELECT ${SUMMARY_COLUMNS} FROM documents d
         LEFT JOIN document_thumbnails t ON t.document_id = d.id
         WHERE d.owner_id = ? ORDER BY d.updated_at DESC`,
      )
      .all(ownerId) as unknown as DocumentSummary[];
  }

  /** Whether someone may open a document: it's theirs (false too when there's no such document). */
  owns(id: string, userId: string): boolean {
    const row = this.#db
      .prepare('SELECT owner_id AS ownerId FROM documents WHERE id = ?')
      .get(id) as { ownerId: string } | undefined;
    return row?.ownerId === userId;
  }

  create(title: string, ownerId: string): DocumentSummary {
    const now = Date.now();
    // Like Docs' ids: long, random and URL-safe.
    const id = randomBytes(24).toString('base64url');
    this.#db
      .prepare(
        'INSERT INTO documents (id, title, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?)',
      )
      .run(id, title, ownerId, now, now);
    return { id, title, createdAt: now, updatedAt: now, thumbnailAt: null };
  }

  get(id: string): Document | undefined {
    return this.#db
      .prepare(
        `SELECT ${SUMMARY_COLUMNS}, d.owner_id AS ownerId, d.revision, d.snapshot,
                d.snapshot_revision AS snapshotRevision
         FROM documents d LEFT JOIN document_thumbnails t ON t.document_id = d.id
         WHERE d.id = ?`,
      )
      .get(id) as unknown as Document | undefined;
  }

  rename(id: string, title: string): boolean {
    return (
      this.#db
        .prepare('UPDATE documents SET title = ?, updated_at = ? WHERE id = ?')
        .run(title, Date.now(), id).changes > 0
    );
  }

  remove(id: string): boolean {
    return this.#db.prepare('DELETE FROM documents WHERE id = ?').run(id).changes > 0;
  }

  /** Keeps a document's thumbnail (a PNG the client draws), replacing any before. */
  saveThumbnail(id: string, image: Uint8Array): boolean {
    if (!this.get(id)) return false;
    this.#db
      .prepare(
        `INSERT INTO document_thumbnails (document_id, image, updated_at) VALUES (?, ?, ?)
         ON CONFLICT (document_id) DO UPDATE SET image = excluded.image, updated_at = excluded.updated_at`,
      )
      .run(id, image, Date.now());
    return true;
  }

  thumbnail(id: string): Uint8Array | undefined {
    const row = this.#db
      .prepare('SELECT image FROM document_thumbnails WHERE document_id = ?')
      .get(id) as { image: Uint8Array } | undefined;
    return row?.image;
  }

  /** Edits saved after `revision`, in order. */
  operationsSince(id: string, revision: number): DocumentOperation[] {
    return this.#db
      .prepare(
        `SELECT revision, session_id AS sessionId, user_id AS userId, user_name AS userName, ops,
                created_at AS createdAt
         FROM document_operations WHERE document_id = ? AND revision > ? ORDER BY revision`,
      )
      .all(id, revision) as unknown as DocumentOperation[];
  }

  /**
   * Saves bundles of edits made on top of `baseRevision`, one revision each. If anyone saved since
   * (`baseRevision` isn't the latest), nothing is saved: the client must catch up, transform its
   * edits past the new ones and send them again.
   */
  append(
    id: string,
    baseRevision: number,
    bundles: string[],
    author: { sessionId: string; userId: string; userName: string },
  ): { revisions: DocumentOperation[] } | { conflict: number } | undefined {
    const document = this.get(id);
    if (!document) return undefined;
    if (baseRevision !== document.revision) return { conflict: document.revision };
    const now = Date.now();
    const insert = this.#db.prepare(
      `INSERT INTO document_operations (document_id, revision, session_id, user_id, user_name, ops, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    );
    const revisions: DocumentOperation[] = [];
    this.#db.exec('BEGIN');
    try {
      bundles.forEach((ops, i) => {
        const revision = baseRevision + i + 1;
        insert.run(id, revision, author.sessionId, author.userId, author.userName, ops, now);
        revisions.push({ revision, ...author, ops, createdAt: now });
      });
      this.#db
        .prepare('UPDATE documents SET revision = ?, updated_at = ? WHERE id = ?')
        .run(baseRevision + bundles.length, now, id);
      this.#db.exec('COMMIT');
    } catch (error) {
      this.#db.exec('ROLLBACK');
      throw error;
    }
    return { revisions };
  }

  /** Keeps a snapshot of the document at `revision` (newer than the one kept, and saved). */
  saveSnapshot(id: string, revision: number, snapshot: string): boolean {
    const document = this.get(id);
    if (!document || revision <= document.snapshotRevision || revision > document.revision) {
      return false;
    }
    this.#db
      .prepare('UPDATE documents SET snapshot = ?, snapshot_revision = ? WHERE id = ?')
      .run(snapshot, revision, id);
    return true;
  }
}
