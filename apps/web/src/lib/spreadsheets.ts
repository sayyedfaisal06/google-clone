import type { WireOp, WorkbookSnapshot } from '../components/grid/wire.ts';
import { api } from './api.ts';

export interface SpreadsheetSummary {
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
  ops: WireOp[];
  createdAt: number;
}

/** A spreadsheet as loaded: its latest snapshot and the changes saved since. */
export interface LoadedSpreadsheet extends SpreadsheetSummary {
  revision: number;
  snapshot: WorkbookSnapshot | null;
  snapshotRevision: number;
  operations: SavedChanges[];
}

export interface VersionSummary {
  id: number;
  revision: number;
  /** Set for versions named by someone; others were saved automatically. */
  name: string | null;
  userName: string;
  createdAt: number;
}

const base = '/api/spreadsheets';

export async function listSpreadsheets(): Promise<SpreadsheetSummary[]> {
  const { data } = await api.get<{ spreadsheets: SpreadsheetSummary[] }>(base);
  return data.spreadsheets;
}

export async function createSpreadsheet(title?: string): Promise<SpreadsheetSummary> {
  const { data } = await api.post<SpreadsheetSummary>(base, { title });
  return data;
}

export async function loadSpreadsheet(id: string): Promise<LoadedSpreadsheet> {
  const { data } = await api.get<LoadedSpreadsheet>(`${base}/${encodeURIComponent(id)}`);
  return data;
}

export async function renameSpreadsheet(id: string, title: string): Promise<void> {
  await api.patch(`${base}/${encodeURIComponent(id)}`, { title });
}

/** The picture of a spreadsheet for its card (the time makes a new picture a new URL). */
export function thumbnailUrl(spreadsheet: SpreadsheetSummary): string | null {
  if (spreadsheet.thumbnailAt === null) return null;
  const id = encodeURIComponent(spreadsheet.id);
  return `${import.meta.env.VITE_API_URL}${base}/${id}/thumbnail?v=${spreadsheet.thumbnailAt}`;
}

export async function deleteSpreadsheet(id: string): Promise<void> {
  await api.delete(`${base}/${encodeURIComponent(id)}`);
}

export async function listVersions(id: string): Promise<VersionSummary[]> {
  const { data } = await api.get<{ versions: VersionSummary[] }>(
    `${base}/${encodeURIComponent(id)}/versions`,
  );
  return data.versions;
}

export async function loadVersion(id: string, versionId: number): Promise<WorkbookSnapshot> {
  const { data } = await api.get<{ snapshot: WorkbookSnapshot }>(
    `${base}/${encodeURIComponent(id)}/versions/${versionId}`,
  );
  return data.snapshot;
}
