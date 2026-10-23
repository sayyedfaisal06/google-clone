import request from 'supertest';
import { describe, expect, it } from 'vitest';

import { createApp } from '../src/app.js';
import { env } from '../src/config/env.js';
import { Hub } from '../src/spreadsheets/hub.js';
import type { Listener } from '../src/spreadsheets/hub.js';

type App = ReturnType<typeof createApp>;

/** A client of `app` signed up with this email. */
async function signUp(app: App, email: string, name = email.split('@')[0] ?? email) {
  const agent = request.agent(app);
  await agent.post('/api/auth/signup').send({ name, email, password: 'correct horse' }).expect(201);
  return agent;
}

/** Ada's app with one spreadsheet of hers. */
async function setUp() {
  const app = createApp(env);
  const ada = await signUp(app, 'ada@example.com', 'Ada');
  const { id } = (await ada.post('/api/spreadsheets').send({ title: 'Budget' })).body as {
    id: string;
  };
  return { app, ada, id, url: `/api/spreadsheets/${id}` };
}

const cellOps = [[{ t: 'cells', s: 0, v: [[0, 0, 'x']] }]];
const commentOps = [[{ t: 'comment', s: 0, row: 0, col: 0, v: { kind: 'add' } }]];

describe('sharing with people', () => {
  it('gives them the spreadsheet, with their role, once they have an account', async () => {
    const { app, ada, id, url } = await setUp();
    const shared = await ada.put(`${url}/sharing/people/Bob@Example.com`).send({ role: 'viewer' });
    expect(shared.status).toBe(200);
    expect(shared.body.people).toEqual([{ email: 'bob@example.com', name: null, role: 'viewer' }]);

    const bob = await signUp(app, 'bob@example.com', 'Bob');
    expect((await bob.get('/api/spreadsheets')).body.spreadsheets).toMatchObject([
      { id, title: 'Budget', access: 'viewer', ownerName: 'Ada' },
    ]);
    expect((await bob.get(url)).body.access).toBe('viewer');
    expect((await ada.get(`${url}/sharing`)).body).toMatchObject({
      owner: { name: 'Ada', email: 'ada@example.com' },
      link: null,
      people: [{ email: 'bob@example.com', name: 'Bob', role: 'viewer' }],
    });
  });

  it('lets each role do only what it may', async () => {
    const { app, ada, url } = await setUp();
    for (const [email, role] of [
      ['viewer@example.com', 'viewer'],
      ['commenter@example.com', 'commenter'],
      ['editor@example.com', 'editor'],
    ]) {
      await ada.put(`${url}/sharing/people/${email}`).send({ role }).expect(200);
    }
    const viewer = await signUp(app, 'viewer@example.com');
    const commenter = await signUp(app, 'commenter@example.com');
    const editor = await signUp(app, 'editor@example.com');
    const save = (agent: typeof ada, bundles: unknown[][], baseRevision: number) =>
      agent.post(`${url}/save`).send({ sessionId: 's', baseRevision, bundles });

    // Viewers only look (and show where they are).
    expect((await save(viewer, commentOps, 0)).status).toBe(403);
    expect((await viewer.patch(url).send({ title: 'Mine' })).status).toBe(403);
    expect((await viewer.get(`${url}/versions`)).status).toBe(403);
    expect((await viewer.get(`${url}/sharing`)).status).toBe(403);
    await viewer.post(`${url}/presence`).send({ sessionId: 'v', selection: null }).expect(204);

    // Commenters only comment.
    expect((await save(commenter, cellOps, 0)).status).toBe(403);
    expect((await save(commenter, commentOps, 0)).status).toBe(200);

    // Editors edit, but don't delete it or change who it's shared with.
    expect((await save(editor, cellOps, 1)).status).toBe(200);
    expect((await editor.patch(url).send({ title: 'Plans' })).status).toBe(200);
    expect((await editor.get(`${url}/sharing`)).status).toBe(200);
    expect((await editor.delete(url)).status).toBe(403);
    expect(
      (await editor.put(`${url}/sharing/people/x@example.com`).send({ role: 'editor' })).status,
    ).toBe(403);
  });

  it('stops when it is no longer shared with them', async () => {
    const { app, ada, url } = await setUp();
    await ada.put(`${url}/sharing/people/bob@example.com`).send({ role: 'editor' });
    const bob = await signUp(app, 'bob@example.com');
    await bob.get(url).expect(200);
    await ada.delete(`${url}/sharing/people/bob@example.com`).expect(200);

    expect((await bob.get(url)).status).toBe(404);
    expect((await bob.get('/api/spreadsheets')).body.spreadsheets).toEqual([]);
    expect((await ada.delete(`${url}/sharing/people/bob@example.com`)).status).toBe(404);
  });

  it('checks who and what it is shared with', async () => {
    const { ada, url } = await setUp();
    expect(
      (await ada.put(`${url}/sharing/people/ada@example.com`).send({ role: 'editor' })).status,
    ).toBe(400);
    expect(
      (await ada.put(`${url}/sharing/people/bob@example.com`).send({ role: 'owner' })).status,
    ).toBe(400);
    expect(
      (await ada.put(`${url}/sharing/people/not-an-email`).send({ role: 'viewer' })).status,
    ).toBe(400);
  });
});

describe('sharing with anyone with the link', () => {
  it('lets anyone signed in open it, and keeps it on their home page once opened', async () => {
    const { app, ada, id, url } = await setUp();
    const carol = await signUp(app, 'carol@example.com');
    expect((await carol.get(url)).status).toBe(404);

    await ada.put(`${url}/sharing/link`).send({ role: 'commenter' }).expect(200);
    expect((await carol.get('/api/spreadsheets')).body.spreadsheets).toEqual([]);
    expect((await carol.get(url)).body.access).toBe('commenter');
    expect((await carol.get('/api/spreadsheets')).body.spreadsheets).toMatchObject([
      { id, access: 'commenter' },
    ]);

    // Someone it's shared with gets the more of their role and the link's.
    await ada.put(`${url}/sharing/people/carol@example.com`).send({ role: 'viewer' });
    expect((await carol.get(url)).body.access).toBe('commenter');

    await ada.put(`${url}/sharing/link`).send({ role: null }).expect(200);
    expect((await carol.get(url)).body.access).toBe('viewer');
    await ada.delete(`${url}/sharing/people/carol@example.com`);
    expect((await carol.get(url)).status).toBe(404);
    expect((await carol.get('/api/spreadsheets')).body.spreadsheets).toEqual([]);
  });
});

describe('access changes while open', () => {
  it('tells everyone their new access, and ends the stream of anyone shut out', () => {
    const hub = new Hub();
    const listener = (sessionId: string, email: string) => {
      const written: string[] = [];
      let ended = false;
      const res = {
        write: (text: string) => written.push(text),
        end: () => {
          ended = true;
        },
      };
      const value = {
        spreadsheetId: 'sheet',
        sessionId,
        user: { id: sessionId, name: sessionId },
        email,
        res,
      } as unknown as Listener;
      return { value, written, ended: () => ended };
    };
    const stays = listener('a', 'stays@example.com');
    const goes = listener('b', 'goes@example.com');
    hub.join(stays.value);
    hub.join(goes.value);

    hub.accessChanged('sheet', ({ email }) => (email === 'stays@example.com' ? 'editor' : null));
    hub.closeAll();

    expect(stays.written.join('')).toContain('event: access\ndata: {"access":"editor"}');
    expect(goes.written.join('')).toContain('event: access\ndata: {"access":null}');
    expect(goes.ended()).toBe(true);
    // The one who stays is told the other left.
    expect(stays.written.join('')).toContain('event: leave\ndata: {"sessionId":"b"}');
  });
});
