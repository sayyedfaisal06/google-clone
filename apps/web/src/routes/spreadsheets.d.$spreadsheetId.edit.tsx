import { createFileRoute } from '@tanstack/react-router';
import { useEffect, useState } from 'react';

import App from '../App.tsx';
import { AppLayout } from '../components/AppLayout.tsx';
import { WorkbookProvider } from '../components/WorkbookProvider.tsx';
import type { Workbook } from '../components/grid/workbook.ts';
import { loadSpreadsheet } from '../lib/spreadsheets.ts';
import type { LoadedSpreadsheet } from '../lib/spreadsheets.ts';
import { SyncClient } from '../lib/sync.ts';
import { currentUser } from '../lib/user.ts';

/**
 * A spreadsheet, at the URL Sheets uses: `/spreadsheets/d/<id>/edit#gid=<sheet>`. It's loaded once
 * each time it's opened, and not again while open (not when the hash changes either): from then on
 * the sync keeps it up to date, also through a lost connection.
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
  useSheetInUrl(sync.workbook);

  // The tab shows the spreadsheet's title, as in Sheets.
  useEffect(() => {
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
      <AppLayout>
        <App />
      </AppLayout>
    </WorkbookProvider>
  );
}

/**
 * The shown sheet is in the URL's hash (`#gid=123`), as in Sheets: opening such a link shows that
 * sheet, and going to another sheet updates it (without adding to the history).
 */
function useSheetInUrl(workbook: Workbook) {
  useEffect(() => {
    const showFromHash = () => {
      const gid = /(?:^#|&)gid=(\d+)/.exec(window.location.hash)?.[1];
      const sheet = gid === undefined ? undefined : workbook.sheetByGid(Number(gid));
      if (sheet) workbook.setActiveSheet(sheet.id);
    };
    const writeHash = () => {
      const hash = `#gid=${workbook.activeSheet.gid}`;
      if (window.location.hash !== hash) {
        // Keep the router's state in the entry.
        window.history.replaceState(window.history.state, '', hash);
      }
    };
    showFromHash();
    writeHash();
    window.addEventListener('hashchange', showFromHash);
    const unsubscribe = workbook.subscribe(writeHash);
    return () => {
      window.removeEventListener('hashchange', showFromHash);
      unsubscribe();
    };
  }, [workbook]);
}
