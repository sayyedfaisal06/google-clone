import express, { Router } from 'express';
import { z } from 'zod';

import { HttpError } from '../lib/http-error.js';
import { send } from '../spreadsheets/hub.js';
import type { Hub, Listener } from '../spreadsheets/hub.js';
import type { Operation, SpreadsheetStore } from '../spreadsheets/store.js';

const titleSchema = z.string().trim().min(1).max(200);
const sessionSchema = z.object({
  sessionId: z.string().min(1).max(100),
  userId: z.string().min(1).max(100),
  userName: z.string().trim().min(1).max(100),
});
const saveSchema = sessionSchema.extend({
  baseRevision: z.number().int().min(0),
  /** Each bundle is a list of the client's operations; the server stores them as they are. */
  bundles: z.array(z.array(z.unknown())).min(1).max(100),
});
const snapshotSchema = z.object({
  revision: z.number().int().min(1),
  snapshot: z.record(z.string(), z.unknown()),
  userName: z.string().trim().min(1).max(100),
});
const versionSchema = snapshotSchema.extend({
  revision: z.number().int().min(0),
  name: z.string().trim().min(1).max(200),
});
const presenceSchema = sessionSchema.extend({ selection: z.unknown() });

function parse<T>(schema: z.ZodType<T>, body: unknown): T {
  const result = schema.safeParse(body);
  if (!result.success) {
    throw new HttpError(400, z.prettifyError(result.error), 'INVALID_BODY');
  }
  return result.data;
}

/** A saved bundle as sent to clients (its ops parsed back from JSON). */
function changes(operation: Operation) {
  const { ops, ...rest } = operation;
  return { ...rest, ops: JSON.parse(ops) as unknown };
}

/**
 * Spreadsheets: list, create, rename and delete them; load one (its latest snapshot and the
 * edits since); save edits (ordered into revisions, as Sheets' /save); stream others' edits and
 * presence (Server-Sent Events, as Sheets' /bind); snapshots and the version history.
 */
export function createSpreadsheetsRouter(store: SpreadsheetStore, hub: Hub) {
  const router = Router();

  const find = (id: string) => {
    const spreadsheet = store.get(id);
    if (!spreadsheet) throw new HttpError(404, 'Spreadsheet not found', 'NOT_FOUND');
    return spreadsheet;
  };

  router.get('/', (_req, res) => {
    res.json({ spreadsheets: store.list() });
  });

  router.post('/', (req, res) => {
    const { title } = parse(z.object({ title: titleSchema.optional() }), req.body ?? {});
    res.status(201).json(store.create(title ?? 'Untitled spreadsheet'));
  });

  router.get('/:id', (req, res) => {
    const spreadsheet = find(req.params.id);
    const { snapshot, ...rest } = spreadsheet;
    res.json({
      ...rest,
      snapshot: snapshot === null ? null : (JSON.parse(snapshot) as unknown),
      operations: store.operationsSince(spreadsheet.id, spreadsheet.snapshotRevision).map(changes),
    });
  });

  router.patch('/:id', (req, res) => {
    const { title } = parse(z.object({ title: titleSchema }), req.body);
    if (!store.rename(req.params.id, title)) {
      throw new HttpError(404, 'Spreadsheet not found', 'NOT_FOUND');
    }
    hub.broadcast(req.params.id, 'title', { title });
    res.json({ id: req.params.id, title });
  });

  router.delete('/:id', (req, res) => {
    if (!store.remove(req.params.id))
      throw new HttpError(404, 'Spreadsheet not found', 'NOT_FOUND');
    res.status(204).end();
  });

  router.post('/:id/save', (req, res) => {
    const body = parse(saveSchema, req.body);
    const result = store.append(
      req.params.id,
      body.baseRevision,
      body.bundles.map((bundle) => JSON.stringify(bundle)),
      { sessionId: body.sessionId, userId: body.userId, userName: body.userName },
    );
    if (!result) throw new HttpError(404, 'Spreadsheet not found', 'NOT_FOUND');
    if ('conflict' in result) {
      // Someone saved first: the client catches up from the event stream, rebases and resends.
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
    const saved = store.saveSnapshot(
      req.params.id,
      body.revision,
      JSON.stringify(body.snapshot),
      body.userName,
    );
    res.json({ saved });
  });

  router.get('/:id/events', (req, res) => {
    const spreadsheet = find(req.params.id);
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
    const listener: Listener = {
      spreadsheetId: spreadsheet.id,
      sessionId: query.sessionId,
      user: { id: query.userId, name: query.userName },
      res,
    };
    // Edits saved since the client's snapshot or last event come first.
    for (const operation of store.operationsSince(spreadsheet.id, since)) {
      send(listener, 'changes', changes(operation), operation.revision);
    }
    hub.join(listener);
    req.on('close', () => hub.leave(listener));
  });

  router.post('/:id/presence', (req, res) => {
    const body = parse(presenceSchema, req.body);
    hub.broadcast(
      req.params.id,
      'selection',
      {
        sessionId: body.sessionId,
        user: { id: body.userId, name: body.userName },
        selection: body.selection,
      },
      { except: body.sessionId },
    );
    res.status(204).end();
  });

  // The picture on the spreadsheet's card on the home page, drawn by a client.
  router.put('/:id/thumbnail', express.raw({ type: 'image/png', limit: '1mb' }), (req, res) => {
    const image: unknown = req.body;
    if (!Buffer.isBuffer(image) || image.length === 0) {
      throw new HttpError(400, 'Send the thumbnail as image/png', 'INVALID_BODY');
    }
    if (!store.saveThumbnail(req.params.id, image)) {
      throw new HttpError(404, 'Spreadsheet not found', 'NOT_FOUND');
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

  router.get('/:id/versions', (req, res) => {
    find(req.params.id);
    res.json({ versions: store.listVersions(req.params.id) });
  });

  router.post('/:id/versions', (req, res) => {
    const body = parse(versionSchema, req.body);
    find(req.params.id);
    const version = store.addVersion(
      req.params.id,
      body.revision,
      body.name,
      JSON.stringify(body.snapshot),
      body.userName,
    );
    res.status(201).json(version);
  });

  router.get('/:id/versions/:versionId', (req, res) => {
    const snapshot = store.versionSnapshot(req.params.id, Number(req.params.versionId));
    if (!snapshot) throw new HttpError(404, 'Version not found', 'NOT_FOUND');
    res.json({ snapshot: JSON.parse(snapshot) as unknown });
  });

  return router;
}
