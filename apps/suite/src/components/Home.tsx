import { AppLauncher } from './AppLauncher.tsx';
import styles from './Home.module.css';

/** The home page: the suite's apps, to go to. */
export function Home() {
  return (
    <main className={styles.page}>
      <h1 className={styles.title}>Suite</h1>
      <AppLauncher />
    </main>
  );
}
