import { Link, useRouter } from '@tanstack/react-router';
import type { FormEvent, ReactNode } from 'react';
import { useEffect, useId, useState } from 'react';

import { afterSignIn, authErrorMessage, signIn, signUp } from './auth.ts';
import styles from './AuthPage.module.css';

interface AuthPageProps {
  mode: 'login' | 'signup';
  /** The app being signed in to ("to continue to …"), and its logo. */
  appName: string;
  logo: ReactNode;
  /** The page to go back to once signed in (where someone was when their session expired). */
  redirect?: string;
}

/**
 * Signing in (email and password) or making an account (name too), on a card in the middle of the
 * page, as Google's sign-in is. Either goes home, except that signing in after a session expired
 * goes back to `redirect`.
 */
export function AuthPage({ mode, appName, logo, redirect }: AuthPageProps) {
  const router = useRouter();
  const id = useId();
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const signingUp = mode === 'signup';

  // A spreadsheet's picture from before a reload (the spreadsheet app's index.html) isn't for
  // this page.
  useEffect(() => {
    document.getElementById('reload-snapshot')?.remove();
    document.getElementById('reload-snapshot-style')?.remove();
  }, []);

  useEffect(() => {
    document.title = signingUp ? 'Create your account' : 'Sign in';
  }, [signingUp]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      if (signingUp) await signUp(name, email, password);
      else await signIn(email, password);
      router.history.push(signingUp ? '/' : afterSignIn(redirect));
    } catch (failure) {
      setError(authErrorMessage(failure));
      setBusy(false);
    }
  }

  return (
    <main className={styles.page}>
      <form className={styles.card} onSubmit={(event) => void submit(event)} noValidate>
        {logo}
        <h1 className={styles.title}>{signingUp ? 'Create your account' : 'Sign in'}</h1>
        <p className={styles.subtitle}>to continue to {appName}</p>

        {signingUp && (
          <label className={styles.field}>
            <span className={styles.label}>Name</span>
            <input
              className={styles.input}
              name="name"
              autoComplete="name"
              required
              maxLength={100}
              value={name}
              onChange={(event) => setName(event.target.value)}
              autoFocus
            />
          </label>
        )}
        <label className={styles.field}>
          <span className={styles.label}>Email</span>
          <input
            className={styles.input}
            type="email"
            name="email"
            autoComplete="email"
            required
            maxLength={254}
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            autoFocus={!signingUp}
          />
        </label>
        <div className={styles.field}>
          <label className={styles.label} htmlFor={`${id}-password`}>
            Password
          </label>
          <input
            id={`${id}-password`}
            className={styles.input}
            type={showPassword ? 'text' : 'password'}
            name="password"
            autoComplete={signingUp ? 'new-password' : 'current-password'}
            required
            minLength={signingUp ? 8 : undefined}
            maxLength={200}
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            aria-describedby={signingUp ? `${id}-hint` : undefined}
          />
          {signingUp && (
            <span id={`${id}-hint`} className={styles.hint}>
              Use 8 characters or more
            </span>
          )}
        </div>
        <label className={styles.check}>
          <input
            type="checkbox"
            checked={showPassword}
            onChange={(event) => setShowPassword(event.target.checked)}
          />
          Show password
        </label>

        <p className={styles.error} role="alert">
          {error}
        </p>

        <div className={styles.actions}>
          <Link to={signingUp ? '/login' : '/signup'} className={styles.switch}>
            {signingUp ? 'Sign in instead' : 'Create account'}
          </Link>
          <button type="submit" className={styles.primary} disabled={busy}>
            {signingUp ? 'Create account' : 'Sign in'}
          </button>
        </div>
      </form>
    </main>
  );
}
