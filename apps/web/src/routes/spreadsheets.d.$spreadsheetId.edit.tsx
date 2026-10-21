import { createFileRoute } from '@tanstack/react-router';
import { useEffect, useState } from 'react';

import App from '../App.tsx';
import { AppLayout } from '../components/AppLayout.tsx';
import { WorkbookProvider } from '../components/WorkbookProvider.tsx';
import { addressRange, parseAddress } from '../components/grid/address.ts';
import { useWorkbook } from '../components/grid/workbook-context.ts';
import { markOpened } from '../lib/recent.ts';
import { loadSpreadsheet } from '../lib/spreadsheets.ts';
import type { LoadedSpreadsheet } from '../lib/spreadsheets.ts';
import { SyncClient } from '../lib/sync.ts';
import { currentUser } from '../lib/user.ts';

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
});

function SpreadsheetPage() {
  const loaded = Route.useLoaderData();
  return <Spreadsheet key={loaded.id} loaded={loaded} />;
}

function Spreadsheet({ loaded }: { loaded: LoadedSpreadsheet }) {
  const [sync] = useState(() => new SyncClient(loaded, currentUser()));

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
