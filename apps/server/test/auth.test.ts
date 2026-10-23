import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import request from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createApp, createServices } from '../src/app.js';
import { env } from '../src/config/env.js';

const ada = { name: 'Ada Lovelace', email: 'ada@example.com', password: 'correct horse' };
const bob = { name: 'Bob', email: 'bob@example.com', password: 'battery staple' };

/** A client of `app` signed up as `account`. */
async function signUp(app: ReturnType<typeof createApp>, account: typeof ada) {
  const agent = request.agent(app);
  await agent.post('/api/auth/signup').send(account).expect(201);
  return agent;
}

describe('accounts', () => {
  it('signs up, says who is signed in, and signs out', async () => {
    const agent = request.agent(createApp(env));
    const signup = await agent
      .post('/api/auth/signup')
      .send({ ...ada, email: ' Ada@Example.com ' });

    expect(signup.status).toBe(201);
    expect(signup.body.user).toMatchObject({ name: 'Ada Lovelace', email: 'ada@example.com' });
    expect(JSON.stringify(signup.body)).not.toContain('correct horse');
    const cookie = String(signup.headers['set-cookie']);
    expect(cookie).toMatch(/^sid=/);
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/SameSite=Lax/i);

    expect((await agent.get('/api/auth/me')).body.user).toEqual(signup.body.user);
    await agent.post('/api/auth/logout').expect(204);
    const after = await agent.get('/api/auth/me');
    expect(after.status).toBe(401);
    expect(after.body.error).toMatchObject({ code: 'UNAUTHENTICATED' });
  });

  it('signs in with the right password only', async () => {
    const app = createApp(env);
    await signUp(app, ada);
    const wrong = await request(app)
      .post('/api/auth/login')
      .send({ email: ada.email, password: 'wrong password' });
    const unknown = await request(app)
      .post('/api/auth/login')
      .send({ email: 'nobody@example.com', password: ada.password });
    const right = await request(app)
      .post('/api/auth/login')
      .send({ email: 'ADA@example.com', password: ada.password });

    expect(wrong.status).toBe(401);
    expect(wrong.body.error).toMatchObject({ code: 'INVALID_CREDENTIALS' });
    expect(unknown.status).toBe(401);
    expect(right.status).toBe(200);
    expect(right.body.user.email).toBe(ada.email);
    expect(String(right.headers['set-cookie'])).toMatch(/^sid=/);
  });

  it('checks what is signed up with', async () => {
    const app = createApp(env);
    await signUp(app, ada);
    const taken = await request(app)
      .post('/api/auth/signup')
      .send({ ...bob, email: 'ADA@example.com' });
    const short = await request(app)
      .post('/api/auth/signup')
      .send({ ...bob, password: 'short' });
    const email = await request(app)
      .post('/api/auth/signup')
      .send({ ...bob, email: 'not an email' });

    expect(taken.status).toBe(409);
    expect(taken.body.error).toMatchObject({ code: 'EMAIL_TAKEN' });
    expect(short.status).toBe(400);
    expect(short.body.error.message).toMatch(/8 characters/);
    expect(email.status).toBe(400);
  });

  it('changes the name others see', async () => {
    const agent = await signUp(createApp(env), ada);
    const res = await agent.patch('/api/auth/me').send({ name: '  Countess  ' });

    expect(res.body.user).toMatchObject({ name: 'Countess', email: ada.email });
    expect((await agent.get('/api/auth/me')).body.user.name).toBe('Countess');
  });

  it('says when a session has expired, rather than that no one signed in', async () => {
    const app = createApp(env);
    const agent = await signUp(app, ada);
    const signup = await agent.get('/api/auth/me').expect(200);
    expect(signup.body.user.email).toBe(ada.email);

    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(Date.now() + 31 * 24 * 60 * 60 * 1000);
      const expired = await agent.get('/api/auth/me');
      expect(expired.status).toBe(401);
      expect(expired.body.error).toMatchObject({ code: 'SESSION_EXPIRED' });
      // It stays expired (for every request) until signing in again or out.
      const again = await agent.get('/api/spreadsheets');
      expect(again.body.error).toMatchObject({ code: 'SESSION_EXPIRED' });
      await agent.post('/api/auth/logout').expect(204);
      const after = await agent.get('/api/auth/me');
      expect(after.body.error).toMatchObject({ code: 'UNAUTHENTICATED' });
    } finally {
      vi.useRealTimers();
    }

    const unknown = await request(app).get('/api/spreadsheets').set('Cookie', 'sid=made-up');
    expect(unknown.body.error).toMatchObject({ code: 'SESSION_EXPIRED' });
  });

  it('keeps the cookie longer than the session, so an expired one can be told apart', async () => {
    const res = await request(createApp(env)).post('/api/auth/signup').send(ada);
    const maxAge = Number(/Max-Age=(\d+)/i.exec(String(res.headers['set-cookie']))?.[1]);

    expect(maxAge).toBeGreaterThan(30 * 24 * 60 * 60);
  });

  it('limits sign-in attempts', async () => {
    const app = createApp({ ...env, AUTH_RATE_LIMIT_MAX: 2 });
    const attempt = () =>
      request(app).post('/api/auth/login').send({ email: ada.email, password: 'guess' });
    await attempt();
    await attempt();

    expect((await attempt()).status).toBe(429);
  });
});

describe('spreadsheets with accounts', () => {
  it('need someone signed in', async () => {
    const res = await request(createApp(env)).get('/api/spreadsheets');

    expect(res.status).toBe(401);
  });

  it("are each account's own", async () => {
    const app = createApp(env);
    const adas = await signUp(app, ada);
    const bobs = await signUp(app, bob);
    const { id } = (await adas.post('/api/spreadsheets').send({ title: 'Plans' })).body as {
      id: string;
    };

    expect((await adas.get('/api/spreadsheets')).body.spreadsheets).toHaveLength(1);
    expect((await bobs.get('/api/spreadsheets')).body.spreadsheets).toEqual([]);
    for (const res of [
      await bobs.get(`/api/spreadsheets/${id}`),
      await bobs.patch(`/api/spreadsheets/${id}`).send({ title: 'Mine' }),
      await bobs.delete(`/api/spreadsheets/${id}`),
      await bobs.get(`/api/spreadsheets/${id}/versions`),
      await bobs
        .post(`/api/spreadsheets/${id}/save`)
        .send({ sessionId: 's', baseRevision: 0, bundles: [[]] }),
    ]) {
      expect(res.status).toBe(404);
    }
    expect((await adas.get(`/api/spreadsheets/${id}`)).body.title).toBe('Plans');
  });

  it('save who made each change from the session, not from what the client says', async () => {
    const agent = await signUp(createApp(env), ada);
    const { id } = (await agent.post('/api/spreadsheets').send({})).body as { id: string };
    await agent
      .post(`/api/spreadsheets/${id}/save`)
      .send({
        sessionId: 's1',
        userId: 'someone',
        userName: 'Someone else',
        baseRevision: 0,
        bundles: [[]],
      })
      .expect(200);
    const loaded = (await agent.get(`/api/spreadsheets/${id}`)).body as {
      operations: { userName: string; userId: string }[];
    };

    expect(loaded.operations[0]?.userName).toBe('Ada Lovelace');
    expect(loaded.operations[0]?.userId).not.toBe('someone');
  });
});

describe('spreadsheets made before accounts', () => {
  let dir: string | null = null;
  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
    dir = null;
  });

  it('go to the first account made', async () => {
    dir = mkdtempSync(join(tmpdir(), 'spreadsheets-'));
    const path = join(dir, 'old.db');
    // A database as it was before accounts.
    const old = new DatabaseSync(path);
    old.exec(`CREATE TABLE spreadsheets (
      id TEXT PRIMARY KEY, title TEXT NOT NULL, created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL, revision INTEGER NOT NULL DEFAULT 0, snapshot TEXT,
      snapshot_revision INTEGER NOT NULL DEFAULT 0)`);
    old
      .prepare('INSERT INTO spreadsheets (id, title, created_at, updated_at) VALUES (?, ?, ?, ?)')
      .run('old-one', 'Budget', 1, 1);
    old.close();

    const services = createServices(path);
    const app = createApp(env, services);
    const first = await signUp(app, ada);
    const second = await signUp(app, bob);

    expect((await first.get('/api/spreadsheets')).body.spreadsheets).toMatchObject([
      { id: 'old-one', title: 'Budget' },
    ]);
    expect((await second.get('/api/spreadsheets')).body.spreadsheets).toEqual([]);
    services.store.close();
  });
});
