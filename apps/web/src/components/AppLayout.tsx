import { Link } from '@tanstack/react-router';
import type { ReactNode } from 'react';

import styles from './AppLayout.module.css';
import { Logo } from './Logo.tsx';
import { MenuBar } from './MenuBar.tsx';
import { SpreadsheetActions, SpreadsheetTitle } from './SpreadsheetHeader.tsx';
import { Toolbar } from './Toolbar.tsx';

interface AppLayoutProps {
  children: ReactNode;
}

/** The spreadsheet page: header (logo, title, menus, people), toolbar, then the sheet. */
export function AppLayout({ children }: AppLayoutProps) {
  return (
    <div className={styles.layout}>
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
      <Toolbar className={styles.toolbar} />
      <main className={styles.main}>{children}</main>
    </div>
  );
}
