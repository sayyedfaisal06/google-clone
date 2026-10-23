import express, { Router } from 'express';
import { z } from 'zod';

import type { DocumentOperation, DocumentStore } from '../documents/store.js';
import { HttpError } from '../lib/http-error.js';
import { userOf } from '../middleware/auth.js';
import { send } from '../spreadsheets/hub.js';
import type { Hub, Listener } from '../spreadsheets/hub.js';

const titleSchema = z.string().trim().min(1).max(200);
/** A browser tab with the document open (its user is the signed-in one). */
const sessionSchema = z.object({ sessionId: z.string().min(1).max(100) });
const saveSchema = sessionSchema.extend({
  baseRevision: z.number().int().min(0),
  /** Each bundle is a list of the client's mutations; the server stores them as they are. */
  bundles: z.array(z.array(z.unknown())).min(1).max(100),
});
const snapshotSchema = z.object({
  revision: z.number().int().min(1),
  snapshot: z.record(z.string(), z.unknown()),
});
const presenceSchema = sessionSchema.extend({ selection: z.unknown() });

function parse<T>(schema: z.ZodType<T>, body: unknown): T {
  const result = schema.safeParse(body);
  if (!result.success) {
    throw new HttpError(400, z.prettifyError(result.error), 'INVALID_BODY');
  }
  return result.data;
}

/** A saved bundle as sent to clients (its mutations parsed back from JSON). */
function changes(operation: DocumentOperation) {
  const { ops, ...rest } = operation;
  return { ...rest, ops: JSON.parse(ops) as unknown };
}

/**
 * Documents: list, create, rename and delete them; load one (its latest snapshot and the edits
 * since, as Docs' model chunks); save edits (ordered into revisions, as Docs' /save); stream
 * others' edits and presence (Server-Sent Events, as Docs' /bind); snapshots and thumbnails.
 * Behind requireUser: each account reaches only its own documents (others are "not found").
 *
 * Event streams go through a Hub like the spreadsheets' (its rooms are keyed by the document's id).
 */
export function createDocumentsRouter(store: DocumentStore, hub: Hub) {
  const router = Router();

  const find = (id: string) => {
    const document = store.get(id);
    if (!document) throw new HttpError(404, 'Document not found', 'NOT_FOUND');
    return document;
  };

  // Every route for one document is for its owner.
  router.param('id', (_req, res, next, id: string) => {
    next(
      store.owns(id, userOf(res).id)
        ? undefined
        : new HttpError(404, 'Document not found', 'NOT_FOUND'),
    );
  });

  router.get('/', (_req, res) => {
    res.json({ documents: store.list(userOf(res).id) });
  });

  router.post('/', (req, res) => {
    const { title } = parse(z.object({ title: titleSchema.optional() }), req.body ?? {});
    const created = store.create(title ?? 'Untitled document', userOf(res).id);
    res.status(201).json(created);
  });

  router.get('/:id', (req, res) => {
    const document = find(req.params.id);
    const { snapshot, ownerId: _ownerId, ...rest } = document;
    res.json({
      ...rest,
      snapshot: snapshot === null ? null : (JSON.parse(snapshot) as unknown),
      operations: store.operationsSince(document.id, document.snapshotRevision).map(changes),
    });
  });

  router.patch('/:id', (req, res) => {
    const { title } = parse(z.object({ title: titleSchema }), req.body);
    if (!store.rename(req.params.id, title)) {
      throw new HttpError(404, 'Document not found', 'NOT_FOUND');
    }
    hub.broadcast(req.params.id, 'title', { title });
    res.json({ id: req.params.id, title });
  });

  router.delete('/:id', (req, res) => {
    if (!store.remove(req.params.id)) throw new HttpError(404, 'Document not found', 'NOT_FOUND');
    res.status(204).end();
  });

  router.post('/:id/save', (req, res) => {
    const body = parse(saveSchema, req.body);
    const user = userOf(res);
    const result = store.append(
      req.params.id,
      body.baseRevision,
      body.bundles.map((bundle) => JSON.stringify(bundle)),
      { sessionId: body.sessionId, userId: user.id, userName: user.name },
    );
    if (!result) throw new HttpError(404, 'Document not found', 'NOT_FOUND');
    if ('conflict' in result) {
      // Someone saved first: the client catches up from the event stream, transforms its edits
      // past theirs and sends them again.
      res.status(409).json({ revision: result.conflict });
      return;
    }
    for (const operation of result.revisions) {
      hub.broadcast(req.params.id, 'changes', changes(operation), { id: operation.revision });
    }
    res.json({ revisions: result.revisions.map((operation) => operation.revision) });
  });

  router.put('/:id/snapshot', (req, res) => {
    const body = parse(snapshotSchema, req.body);
    find(req.params.id);
    const saved = store.saveSnapshot(req.params.id, body.revision, JSON.stringify(body.snapshot));
    res.json({ saved });
  });

  router.get('/:id/events', (req, res) => {
    const document = find(req.params.id);
    const query = parse(
      sessionSchema.extend({ since: z.coerce.number().int().min(0).default(0) }),
      req.query,
    );
    // A reconnecting EventSource says where it got to.
    const lastEventId = Number(req.get('Last-Event-ID'));
    const since = Number.isInteger(lastEventId) && lastEventId > 0 ? lastEventId : query.since;
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      // no-transform keeps compression from buffering the stream.
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    const { id, name, email } = userOf(res);
    const listener: Listener = {
      spreadsheetId: document.id,
      sessionId: query.sessionId,
      user: { id, name },
      email,
      res,
    };
    // Edits saved since the client's snapshot or last event come first.
    for (const operation of store.operationsSince(document.id, since)) {
      send(listener, 'changes', changes(operation), operation.revision);
    }
    hub.join(listener);
    req.on('close', () => hub.leave(listener));
  });

  router.post('/:id/presence', (req, res) => {
    const body = parse(presenceSchema, req.body);
    const { id, name } = userOf(res);
    hub.broadcast(
      req.params.id,
      'selection',
      { sessionId: body.sessionId, user: { id, name }, selection: body.selection },
      { except: body.sessionId },
    );
    res.status(204).end();
  });

  // The picture on the document's card on the home page, drawn by a client.
  router.put('/:id/thumbnail', express.raw({ type: 'image/png', limit: '1mb' }), (req, res) => {
    const image: unknown = req.body;
    if (!Buffer.isBuffer(image) || image.length === 0) {
      throw new HttpError(400, 'Send the thumbnail as image/png', 'INVALID_BODY');
    }
    if (!store.saveThumbnail(req.params.id, image)) {
      throw new HttpError(404, 'Document not found', 'NOT_FOUND');
    }
    res.status(204).end();
  });

  router.get('/:id/thumbnail', (req, res) => {
    const image = store.thumbnail(req.params.id);
    if (!image) throw new HttpError(404, 'Thumbnail not found', 'NOT_FOUND');
    res.set({
      'Content-Type': 'image/png',
      // Shown by the web app, which may be on another origin (URLs change when it does).
      'Cross-Origin-Resource-Policy': 'cross-origin',
      'Cache-Control': 'private, max-age=31536000, immutable',
    });
    res.send(Buffer.from(image));
  });

  return router;
}
