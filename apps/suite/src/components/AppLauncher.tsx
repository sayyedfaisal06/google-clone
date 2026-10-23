import { APPS } from '../apps.ts';
import type { SuiteApp } from '../apps.ts';
import styles from './AppLauncher.module.css';

/** The suite's apps, each a tile that opens it, as Google's app launcher lists them. */
export function AppLauncher() {
  return (
    <nav className={styles.launcher} aria-label="Apps">
      <ul className={styles.apps}>
        {APPS.map((app) => (
          <li key={app.name}>
            <a className={styles.app} href={app.url}>
              <AppIcon app={app} />
              <span className={styles.name}>{app.name}</span>
              <span className={styles.description}>{app.description}</span>
            </a>
          </li>
        ))}
      </ul>
    </nav>
  );
}

/** An app's icon: a page in its colour, with a grid (spreadsheet) or lines of text (doc) on it. */
function AppIcon({ app }: { app: SuiteApp }) {
  return (
    <svg className={styles.icon} viewBox="0 0 40 40" aria-hidden="true">
      <rect x="6" y="2" width="28" height="36" rx="3" fill={app.color} />
      <path
        d={
          app.kind === 'sheet'
            ? 'M12 16h16v14H12zM12 21h16M12 26h16M19 16v14'
            : 'M12 15h16M12 20h16M12 25h16M12 30h10'
        }
        fill="none"
        stroke="#fff"
        strokeWidth="2"
      />
    </svg>
  );
}
