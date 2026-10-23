import { Link } from '@tanstack/react-router';
import type { ReactNode } from 'react';
import { useEffect, useSyncExternalStore } from 'react';

import styles from './AppLayout.module.css';
import { useWorkbook } from './grid/workbook-context.ts';
import { Logo } from './Logo.tsx';
import { MenuBar } from './MenuBar.tsx';
import { SpreadsheetActions, SpreadsheetTitle } from './SpreadsheetHeader.tsx';
import { Toolbar } from './Toolbar.tsx';

interface AppLayoutProps {
  children: ReactNode;
}

/**
 * The spreadsheet page, laid out as Sheets: the header (logo, title, menus, people), the toolbar,
 * then the sheet. Ctrl+Shift+F (or the toolbar's arrow) hides the header, as Sheets' "Hide the
 * menus" does.
 */
export function AppLayout({ children }: AppLayoutProps) {
  const { controller } = useWorkbook();
  const menusHidden = useSyncExternalStore(
    controller.subscribe,
    () => controller.getState().menusHidden,
  );

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.ctrlKey && event.shiftKey && !event.altKey && event.code === 'KeyF') {
        event.preventDefault();
        event.stopPropagation();
        controller.toggleMenus();
      }
    };
    // Before the grid, which would take Ctrl+Shift+F for find and replace.
    document.addEventListener('keydown', onKeyDown, true);
    return () => document.removeEventListener('keydown', onKeyDown, true);
  }, [controller]);

  return (
    <div className={styles.layout} data-menus={menusHidden ? 'hidden' : 'shown'}>
      {!menusHidden && (
        <header className={styles.header}>
          <Link
            to="/"
            className={styles.home}
            aria-label="Spreadsheets home"
            title="Spreadsheets home"
          >
            <Logo />
          </Link>
          <div className={styles.headerMain}>
            <SpreadsheetTitle />
            <MenuBar />
          </div>
          <SpreadsheetActions />
        </header>
      )}
      <Toolbar className={styles.toolbar} />
      <main className={styles.main}>{children}</main>
    </div>
  );
}
