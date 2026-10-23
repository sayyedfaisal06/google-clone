import { isAxiosError } from 'axios';
import { api } from '@spreedsheet-ai/ui/api';

import type { SheetSnapshot } from '../components/grid/model.ts';
import type { WireOp, WorkbookSnapshot } from '../components/grid/wire.ts';
import { Workbook } from '../components/grid/workbook.ts';

/** What someone a spreadsheet is shared with may do with it, as in Sheets (see Share). */
export type Role = 'viewer' | 'commenter' | 'editor';

/** Someone's access to a spreadsheet: the role it's shared with them with, or owning it. */
export type Access = Role | 'owner';

export interface SpreadsheetSummary {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  /** When its picture for the home page was saved, if it has one (see thumbnailUrl). */
  thumbnailAt: number | null;
  /** What the signed-in account may do with it. */
  access: Access;
  /** Whose it is (null for one made before there were accounts). */
  ownerName: string | null;
}

/** Who a spreadsheet is shared with, and what anyone with its link may do (null: no one). */
export interface Sharing {
  owner: { name: string; email: string } | null;
  link: Role | null;
  /** By email; `name` is their account's, once they have one. */
  people: { email: string; name: string | null; role: Role }[];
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
export interface LoadedSpreadsheet extends Omit<SpreadsheetSummary, 'ownerName'> {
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

/**
 * Copy to (a sheet's tab menu in Sheets): adds a copy of a sheet ("Copy of …") to another
 * spreadsheet, or to a new one (then it's that one's only sheet), saved there as one change so it
 * shows for anyone who has it open.
 */
export async function copySheet(
  sheet: SheetSnapshot,
  to: string | null,
): Promise<LoadedSpreadsheet> {
  const target = to ?? (await createSpreadsheet()).id;
  // Someone may save there first: then load it again and add the sheet on top.
  for (let attempt = 0; ; attempt++) {
    const loaded = await loadSpreadsheet(target);
    const workbook = loaded.snapshot ? Workbook.fromSnapshot(loaded.snapshot) : new Workbook();
    for (const changes of loaded.operations) workbook.applyRemote(changes.ops);
    let name = `Copy of ${sheet.name}`;
    for (let n = 2; workbook.sheetByName(name); n++) name = `Copy of ${sheet.name} ${n}`;
    let gid = 0;
    while (gid === 0 || workbook.sheetByGid(gid)) gid = Math.floor(Math.random() * 2e9) + 1;
    const copy: SheetSnapshot = { ...sheet, gid, name, tabHidden: undefined, comments: [] };
    const order = to ? [...workbook.sheets.map((s) => s.gid), gid] : [gid];
    const ops: WireOp[] = [{ t: 'sheets', v: { order, added: [copy] } }];
    try {
      await api.post(`${base}/${encodeURIComponent(target)}/save`, {
        sessionId: crypto.randomUUID(),
        baseRevision: loaded.revision,
        bundles: [ops],
      });
      return loaded;
    } catch (error) {
      if (!(isAxiosError(error) && error.response?.status === 409) || attempt >= 3) throw error;
    }
  }
}

/** Who a spreadsheet is shared with (for those who can edit it). */
export async function getSharing(id: string): Promise<Sharing> {
  const { data } = await api.get<Sharing>(`${base}/${encodeURIComponent(id)}/sharing`);
  return data;
}

/** Shares a spreadsheet with someone, by email, or changes their role (for its owner). */
export async function sharePerson(id: string, email: string, role: Role): Promise<Sharing> {
  const { data } = await api.put<Sharing>(
    `${base}/${encodeURIComponent(id)}/sharing/people/${encodeURIComponent(email)}`,
    { role },
  );
  return data;
}

export async function unsharePerson(id: string, email: string): Promise<Sharing> {
  const { data } = await api.delete<Sharing>(
    `${base}/${encodeURIComponent(id)}/sharing/people/${encodeURIComponent(email)}`,
  );
  return data;
}

/** What anyone with the link may do (null: only the people it's shared with). */
export async function setLinkRole(id: string, role: Role | null): Promise<Sharing> {
  const { data } = await api.put<Sharing>(`${base}/${encodeURIComponent(id)}/sharing/link`, {
    role,
  });
  return data;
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
