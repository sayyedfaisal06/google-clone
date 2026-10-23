import { createFileRoute } from '@tanstack/react-router';
import { useEffect, useState } from 'react';
import { currentUser } from '@spreedsheet-ai/ui/user';

import App from '../App.tsx';
import { AppLayout } from '../components/AppLayout.tsx';
import { OpenError } from '../components/OpenError.tsx';
import { WorkbookProvider } from '../components/WorkbookProvider.tsx';
import { addressRange, parseAddress } from '../components/grid/address.ts';
import type { SheetModel, ViewState } from '../components/grid/model.ts';
import type { Selection } from '../components/grid/selection.ts';
import { useWorkbook } from '../components/grid/workbook-context.ts';
import type { Workbook } from '../components/grid/workbook.ts';
import { markOpened } from '../lib/recent.ts';
import { loadSpreadsheet } from '../lib/spreadsheets.ts';
import type { LoadedSpreadsheet } from '../lib/spreadsheets.ts';
import { SyncClient } from '../lib/sync.ts';

/**
 * A spreadsheet, at the URL Sheets uses: `/spreadsheets/d/<id>/edit?gid=<sheet>#gid=<sheet>`. It's
 * loaded once each time it's opened, and not again while open (not when the URL's sheet changes
 * either): from then on the sync keeps it up to date, also through a lost connection.
 */
export const Route = createFileRoute('/spreadsheets/d/$spreadsheetId/edit')({
  loader: ({ params }) => loadSpreadsheet(params.spreadsheetId),
  shouldReload: false,
  gcTime: 0,
  component: SpreadsheetPage,
  errorComponent: ({ error }) => <OpenError error={error} />,
});

function SpreadsheetPage() {
  const loaded = Route.useLoaderData();
  return <Spreadsheet key={loaded.id} loaded={loaded} />;
}

function Spreadsheet({ loaded }: { loaded: LoadedSpreadsheet }) {
  const [sync] = useState(() => {
    const client = new SyncClient(loaded, currentUser());
    restoreViews(loaded.id, client.workbook);
    // Start on the URL's sheet, so the grid is drawn once.
    const { gid } = urlTarget();
    const sheet = gid === null ? undefined : client.workbook.sheetByGid(gid);
    if (sheet) client.workbook.setActiveSheet(sheet.id);
    return client;
  });

  // The picture of the page shown while it reloaded (see index.html) goes once the grid has been
  // drawn under it (it draws when it's first laid out, in the next frame).
  useEffect(() => {
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(dismissSnapshot);
    });
    return () => cancelAnimationFrame(frame);
  }, []);

  // The tab shows the spreadsheet's title, as in Sheets; the home page lists it as opened now.
  useEffect(() => {
    markOpened(sync.spreadsheetId);
    const original = document.title;
    const update = () => {
      document.title = sync.getState().title;
    };
    update();
    const unsubscribe = sync.subscribe(update);
    return () => {
      unsubscribe();
      document.title = original;
    };
  }, [sync]);

  return (
    <WorkbookProvider sync={sync}>
      <SheetInUrl />
      <KeepOnLeave id={loaded.id} />
      <AppLayout>
        <App />
      </AppLayout>
    </WorkbookProvider>
  );
}

/** `gid=123&range=B2:C5` from the URL's hash (where Sheets keeps them) or its query. */
function urlTarget(): { gid: number | null; range: string | null } {
  const hash = new URLSearchParams(window.location.hash.slice(1));
  const query = new URLSearchParams(window.location.search);
  const gid = hash.get('gid') ?? query.get('gid');
  return {
    gid: gid !== null && /^\d+$/.test(gid) ? Number(gid) : null,
    range: hash.get('range') ?? query.get('range'),
  };
}

/**
 * Keeps the shown sheet in the URL as Sheets does (`?gid=123#gid=123`): opening such a link shows
 * that sheet, `&range=B2:C5` in it also selects those cells, and going to another sheet updates the
 * URL without adding to the history.
 */
function SheetInUrl() {
  const { workbook, controller } = useWorkbook();

  useEffect(() => {
    const showFromUrl = () => {
      const { gid, range } = urlTarget();
      const sheet = gid === null ? undefined : workbook.sheetByGid(gid);
      if (!sheet) return;
      const address = range === null ? null : parseAddress(range);
      controller.showSheet(
        sheet,
        address ? addressRange(address, sheet.rowCount, sheet.columnCount) : undefined,
      );
    };
    const writeUrl = () => {
      const gid = workbook.activeSheet.gid;
      const { gid: shown } = urlTarget();
      if (shown === gid && window.location.search.includes(`gid=${gid}`)) return;
      const query = new URLSearchParams(window.location.search);
      query.set('gid', String(gid));
      // Keep the router's state in the entry.
      window.history.replaceState(window.history.state, '', `?${query}#gid=${gid}`);
    };
    showFromUrl();
    writeUrl();
    window.addEventListener('hashchange', showFromUrl);
    const unsubscribe = workbook.subscribe(writeUrl);
    return () => {
      window.removeEventListener('hashchange', showFromUrl);
      unsubscribe();
    };
  }, [workbook, controller]);

  return null;
}

/**
 * Leaving the page (or reloading it) keeps where each sheet was (its selection and scroll
 * position) for when the spreadsheet is next open, as Sheets does, and a picture of the page to
 * show while it reloads.
 */
function KeepOnLeave({ id }: { id: string }) {
  const { workbook, controller } = useWorkbook();

  useEffect(() => {
    const keep = () => {
      controller.keepView();
      saveViews(id, workbook);
    };
    const onPageHide = () => {
      keep();
      saveSnapshot();
    };
    window.addEventListener('pagehide', onPageHide);
    return () => {
      window.removeEventListener('pagehide', onPageHide);
      keep();
    };
  }, [id, workbook, controller]);

  return null;
}

const viewsKey = (id: string) => `views:${id}`;

/** Each sheet's selection and scroll position, by gid. */
type SavedViews = Record<string, Pick<ViewState, 'selection' | 'scrollLeft' | 'scrollTop'>>;

function saveViews(id: string, workbook: Workbook) {
  const views: SavedViews = {};
  for (const sheet of workbook.sheets) {
    if (!sheet.viewState) continue;
    const { selection, scrollLeft, scrollTop } = sheet.viewState;
    views[sheet.gid] = { selection, scrollLeft, scrollTop };
  }
  try {
    localStorage.setItem(viewsKey(id), JSON.stringify(views));
  } catch {
    // Not kept (storage is full or off): the sheets open at A1.
  }
}

/** Shows each sheet where it was left, if that's still inside it. */
function restoreViews(id: string, workbook: Workbook) {
  let views: SavedViews | null;
  try {
    views = JSON.parse(localStorage.getItem(viewsKey(id)) ?? 'null') as SavedViews | null;
  } catch {
    return;
  }
  if (!views) return;
  for (const sheet of workbook.sheets) {
    const view = views[sheet.gid];
    if (!view || !fits(view.selection, sheet)) continue;
    sheet.viewState = {
      selection: view.selection,
      scrollLeft: Number(view.scrollLeft) || 0,
      scrollTop: Number(view.scrollTop) || 0,
    };
  }
}

function fits(selection: Selection | undefined, sheet: SheetModel): boolean {
  const inside = (cell: { row: number; col: number } | undefined) =>
    !!cell &&
    Number.isInteger(cell.row) &&
    Number.isInteger(cell.col) &&
    cell.row >= 0 &&
    cell.col >= 0 &&
    cell.row < sheet.rowCount &&
    cell.col < sheet.columnCount;
  return (
    !!selection &&
    Array.isArray(selection.ranges) &&
    selection.ranges.length > 0 &&
    selection.ranges.every(
      (range) =>
        inside({ row: range.top, col: range.left }) &&
        inside({ row: range.bottom, col: range.right }) &&
        range.top <= range.bottom &&
        range.left <= range.right,
    ) &&
    inside(selection.active) &&
    inside(selection.anchor)
  );
}

/** Read by the script in index.html, which shows the picture while the page reloads. */
const SNAPSHOT_KEY = 'reload-snapshot';

/**
 * Keeps a picture of the page as it is (its markup and styles, with the grid's canvas as an image)
 * for the tab to show while it reloads, as Sheets shows the first screen of a sheet from the server
 * before its app is running, so a reload doesn't blink.
 */
function saveSnapshot() {
  const root = document.getElementById('root');
  if (!root) return;
  try {
    const copy = root.cloneNode(true) as HTMLElement;
    const canvases = copy.querySelectorAll('canvas');
    root.querySelectorAll('canvas').forEach((canvas, i) => {
      const image = document.createElement('img');
      image.src = canvas.toDataURL();
      image.className = canvas.className;
      image.style.cssText = canvas.style.cssText;
      image.style.width = `${canvas.clientWidth}px`;
      image.style.height = `${canvas.clientHeight}px`;
      image.alt = '';
      canvases[i]?.replaceWith(image);
    });
    // What's typed in fields, and where scrolled areas are scrolled to.
    const fields = copy.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('input, textarea');
    root
      .querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('input, textarea')
      .forEach((field, i) => fields[i]?.setAttribute('value', field.value));
    const elements = copy.querySelectorAll<HTMLElement>('*');
    root.querySelectorAll<HTMLElement>('*').forEach((element, i) => {
      if (element.scrollTop || element.scrollLeft) {
        elements[i]?.setAttribute(
          'data-snapshot-scroll',
          `${element.scrollTop},${element.scrollLeft}`,
        );
      }
    });
    const css = [...document.styleSheets]
      .map((sheet) => {
        try {
          return [...sheet.cssRules].map((rule) => rule.cssText).join('\n');
        } catch {
          // Another site's (the fonts'): index.html loads it again anyway.
          return '';
        }
      })
      .join('\n');
    sessionStorage.setItem(
      SNAPSHOT_KEY,
      JSON.stringify({
        path: location.pathname,
        width: innerWidth,
        height: innerHeight,
        at: Date.now(),
        html: copy.innerHTML,
        css,
      }),
    );
  } catch {
    // Too big to keep, or storage is off: the page reloads as usual.
    try {
      sessionStorage.removeItem(SNAPSHOT_KEY);
    } catch {
      // Storage is off.
    }
  }
}

function dismissSnapshot() {
  document.getElementById('reload-snapshot')?.remove();
  document.getElementById('reload-snapshot-style')?.remove();
}
