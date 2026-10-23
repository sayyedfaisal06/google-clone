import { api } from '@spreedsheet-ai/ui/api';

import type { DocumentSnapshot, Mutation } from '../editor/mutations.ts';

export interface DocumentSummary {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  /** When its picture for the home page was saved, if it has one (see thumbnailUrl). */
  thumbnailAt: number | null;
}

/** A bundle of changes as the server saved it: one revision. */
export interface SavedChanges {
  revision: number;
  sessionId: string;
  userId: string;
  userName: string;
  ops: Mutation[];
  createdAt: number;
}

/** A document as loaded: its latest snapshot and the changes saved since. */
export interface LoadedDocument extends DocumentSummary {
  revision: number;
  snapshot: DocumentSnapshot | null;
  snapshotRevision: number;
  operations: SavedChanges[];
}

const base = '/api/documents';

export async function listDocuments(): Promise<DocumentSummary[]> {
  const { data } = await api.get<{ documents: DocumentSummary[] }>(base);
  return data.documents;
}

export async function createDocument(title?: string): Promise<DocumentSummary> {
  const { data } = await api.post<DocumentSummary>(base, { title });
  return data;
}

export async function loadDocument(id: string): Promise<LoadedDocument> {
  const { data } = await api.get<LoadedDocument>(`${base}/${encodeURIComponent(id)}`);
  return data;
}

export async function renameDocument(id: string, title: string): Promise<void> {
  await api.patch(`${base}/${encodeURIComponent(id)}`, { title });
}

export async function deleteDocument(id: string): Promise<void> {
  await api.delete(`${base}/${encodeURIComponent(id)}`);
}

/** The picture of a document's first page for its card (the time makes a new picture a new URL). */
export function thumbnailUrl(document: DocumentSummary): string | null {
  if (document.thumbnailAt === null) return null;
  const id = encodeURIComponent(document.id);
  return `${import.meta.env.VITE_API_URL}${base}/${id}/thumbnail?v=${document.thumbnailAt}`;
}
