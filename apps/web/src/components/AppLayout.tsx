import type { ReactNode } from 'react';
import { useId, useRef, useState } from 'react';
import { flushSync } from 'react-dom';

import styles from './AppLayout.module.css';
import { MenuBar } from './MenuBar.tsx';
import { SpreadsheetActions, SpreadsheetTitle } from './SpreadsheetHeader.tsx';
import { Toolbar } from './Toolbar.tsx';

interface AppLayoutProps {
  children: ReactNode;
}

export function AppLayout({ children }: AppLayoutProps) {
  const [isSidebarOpen, setIsSidebarOpen] = useState(true);
  const sidebarId = useId();
  const openButtonRef = useRef<HTMLButtonElement>(null);
  const closeButtonRef = useRef<HTMLButtonElement>(null);

  // The clicked toggle disappears, so move focus to the other one to keep keyboard users in place.
  function setSidebarOpen(open: boolean) {
    flushSync(() => setIsSidebarOpen(open));
    (open ? closeButtonRef : openButtonRef).current?.focus();
  }

  return (
    <div className={styles.layout} data-sidebar={isSidebarOpen ? 'open' : 'closed'}>
      {/* `inert` rather than `hidden` keeps the sidebar rendered so it can animate closed. */}
      <aside id={sidebarId} className={styles.sidebar} aria-label="Sidebar" inert={!isSidebarOpen}>
        <div className={styles.sidebarPanel}>
          <div className={styles.sidebarHeader}>
            <button
              ref={closeButtonRef}
              type="button"
              className={styles.toggle}
              aria-label="Close sidebar"
              aria-controls={sidebarId}
              aria-expanded="true"
              onClick={() => setSidebarOpen(false)}
            >
              <SidebarIcon />
            </button>
          </div>
        </div>
      </aside>
      <header className={styles.header}>
        {!isSidebarOpen && (
          <button
            ref={openButtonRef}
            type="button"
            className={styles.toggle}
            aria-label="Open sidebar"
            aria-controls={sidebarId}
            aria-expanded="false"
            onClick={() => setSidebarOpen(true)}
          >
            <SidebarIcon />
          </button>
        )}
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

function SidebarIcon() {
  return (
    <svg
      width="18"
      height="18"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <rect x="3" y="3" width="18" height="18" rx="2" />
      <path d="M9 3v18" />
    </svg>
  );
}
