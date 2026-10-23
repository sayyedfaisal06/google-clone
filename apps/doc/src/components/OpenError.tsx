import { Link, useRouter } from '@tanstack/react-router';
import { isAxiosError } from 'axios';
import { useEffect } from 'react';

import { signOut } from '@spreedsheet-ai/ui/auth';
import { currentUser } from '@spreedsheet-ai/ui/user';
import { Logo } from './Logo.tsx';
import styles from './OpenError.module.css';

/**
 * A document that couldn't be opened: "You need access" (as Docs says) when the account signed in
 * has no access to it (or it doesn't exist), else that it couldn't be loaded.
 */
export function OpenError({ error }: { error: unknown }) {
  const router = useRouter();
  const noAccess = isAxiosError(error) && error.response?.status === 404;

  useEffect(() => {
    document.title = noAccess ? 'You need access' : 'Couldn’t open the document';
  }, [noAccess]);

  return (
    <main className={styles.page}>
      <div className={styles.card}>
        <Logo size={48} />
        <h1 className={styles.title}>
          {noAccess ? 'You need access' : 'Couldn’t open the document'}
        </h1>
        {noAccess ? (
          <>
            <p className={styles.text}>
              Only its owner can open it. Switch to the account that made it.
            </p>
            <p className={styles.text}>You’re signed in as {currentUser().email}.</p>
          </>
        ) : (
          <p className={styles.text}>Check your connection and try again.</p>
        )}
        <div className={styles.actions}>
          {noAccess ? (
            <button type="button" className={styles.outlined} onClick={() => void signOut()}>
              Switch account
            </button>
          ) : (
            <button
              type="button"
              className={styles.outlined}
              onClick={() => void router.invalidate()}
            >
              Try again
            </button>
          )}
          <Link to="/" className={styles.filled}>
            Go to home
          </Link>
        </div>
      </div>
    </main>
  );
}
