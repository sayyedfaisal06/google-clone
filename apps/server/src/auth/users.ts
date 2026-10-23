import { createHash, randomBytes, randomUUID, scrypt, timingSafeEqual } from 'node:crypto';
import type { ScryptOptions } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';

/** An account, as the app shows it (never with its password). */
export interface User {
  id: string;
  email: string;
  name: string;
}

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    email TEXT NOT NULL UNIQUE COLLATE NOCASE,
    name TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS sessions_by_user ON sessions (user_id);
`;

/** How long a sign-in lasts. */
const SESSION_MS = 30 * 24 * 60 * 60 * 1000;

/** scrypt's cost (N = 2^14, r = 8, p = 1: OWASP's minimum), and the key and salt sizes. */
const SCRYPT = { N: 16_384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
const KEY_LENGTH = 64;
const SALT_LENGTH = 16;

function scryptKey(password: string, salt: Buffer, options: ScryptOptions): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(password.normalize('NFKC'), salt, KEY_LENGTH, options, (error, key) =>
      error ? reject(error) : resolve(key),
    );
  });
}

/** A password's hash, with what's needed to check it: `scrypt$N$r$p$salt$key`. */
async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(SALT_LENGTH);
  const key = await scryptKey(password, salt, SCRYPT);
  const { N, r, p } = SCRYPT;
  return ['scrypt', N, r, p, salt.toString('base64'), key.toString('base64')].join('$');
}

async function checkPassword(password: string, hash: string): Promise<boolean> {
  const [scheme, N, r, p, salt, key] = hash.split('$');
  if (scheme !== 'scrypt' || !salt || !key) return false;
  const expected = Buffer.from(key, 'base64');
  const actual = await scryptKey(password, Buffer.from(salt, 'base64'), {
    N: Number(N),
    r: Number(r),
    p: Number(p),
    maxmem: SCRYPT.maxmem,
  });
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

/** Checked when no account has the email, so signing in takes as long either way. */
const NO_ACCOUNT_HASH = await hashPassword(randomUUID());

/** Sessions are kept by a hash of their token, so the database alone can't sign anyone in. */
const tokenHash = (token: string) => createHash('sha256').update(token).digest('hex');

/** Accounts (email and password) and their sign-in sessions, in SQLite. */
export class UserStore {
  readonly #db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.#db = db;
    this.#db.exec(SCHEMA);
  }

  count(): number {
    return (this.#db.prepare('SELECT COUNT(*) AS n FROM users').get() as { n: number }).n;
  }

  /** A new account, or null if one already has the email. */
  async create(email: string, name: string, password: string): Promise<User | null> {
    const passwordHash = await hashPassword(password);
    const user = { id: randomUUID(), email, name };
    const inserted = this.#db
      .prepare(
        `INSERT INTO users (id, email, name, password_hash, created_at) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT (email) DO NOTHING`,
      )
      .run(user.id, email, name, passwordHash, Date.now());
    return inserted.changes > 0 ? user : null;
  }

  /** The account with this email and password, if there is one. */
  async signIn(email: string, password: string): Promise<User | null> {
    const row = this.#db
      .prepare('SELECT id, email, name, password_hash AS hash FROM users WHERE email = ?')
      .get(email) as (User & { hash: string }) | undefined;
    const matches = await checkPassword(password, row?.hash ?? NO_ACCOUNT_HASH);
    return row && matches ? { id: row.id, email: row.email, name: row.name } : null;
  }

  rename(id: string, name: string): User | undefined {
    this.#db.prepare('UPDATE users SET name = ? WHERE id = ?').run(name, id);
    return this.#user(id);
  }

  /** Starts a session for an account: its token (for the cookie) and when it ends. */
  startSession(userId: string): { token: string; expiresAt: number } {
    const token = randomBytes(32).toString('base64url');
    const now = Date.now();
    const expiresAt = now + SESSION_MS;
    this.#db
      .prepare(
        'INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)',
      )
      .run(tokenHash(token), userId, now, expiresAt);
    // Ended sessions go now and then.
    this.#db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(now);
    return { token, expiresAt };
  }

  /** Who a session token signs in, while it lasts. */
  sessionUser(token: string): User | undefined {
    return this.#db
      .prepare(
        `SELECT u.id, u.email, u.name FROM sessions s JOIN users u ON u.id = s.user_id
         WHERE s.token_hash = ? AND s.expires_at > ?`,
      )
      .get(tokenHash(token), Date.now()) as User | undefined;
  }

  endSession(token: string) {
    this.#db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(tokenHash(token));
  }

  #user(id: string): User | undefined {
    return this.#db.prepare('SELECT id, email, name FROM users WHERE id = ?').get(id) as
      User | undefined;
  }
}
