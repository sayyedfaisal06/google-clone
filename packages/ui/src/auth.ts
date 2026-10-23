import { isAxiosError } from 'axios';

import { api } from './api.ts';
import { setCurrentUser } from './user.ts';
import type { Account } from './user.ts';

let loading: Promise<Account | null> | null = null;
let expired = false;

/** Who is signed in (asked of the server once per page load), or null for no one. */
export function loadUser(): Promise<Account | null> {
  loading ??= api.get<{ user: Account }>('/api/auth/me').then(
    ({ data }) => signedIn(data.user),
    (error: unknown) => {
      if (isAxiosError(error) && error.response?.status === 401) {
        expired = sessionEnded(error);
        return null;
      }
      // Not answered (offline, say): ask again on the next page.
      loading = null;
      throw error;
    },
  );
  return loading;
}

function signedIn(user: Account): Account {
  setCurrentUser(user);
  loading = Promise.resolve(user);
  return user;
}

/** Makes an account and signs in to it. */
export async function signUp(name: string, email: string, password: string): Promise<Account> {
  const { data } = await api.post<{ user: Account }>('/api/auth/signup', {
    name,
    email,
    password,
  });
  return signedIn(data.user);
}

export async function signIn(email: string, password: string): Promise<Account> {
  const { data } = await api.post<{ user: Account }>('/api/auth/login', { email, password });
  return signedIn(data.user);
}

/**
 * Signs out and opens the sign-in page afresh, so nothing of the account (its spreadsheets, what's
 * cached) stays in the page.
 */
export async function signOut() {
  try {
    await api.post('/api/auth/logout');
  } finally {
    window.location.assign('/login');
  }
}

/** Changes the name others see. */
export async function rename(name: string): Promise<Account> {
  const { data } = await api.patch<{ user: Account }>('/api/auth/me', { name });
  return signedIn(data.user);
}

/** What to say when signing in or up fails: the server's reason, else that it can't be reached. */
export function authErrorMessage(error: unknown): string {
  if (isAxiosError<{ error?: { message?: string } }>(error)) {
    const message = error.response?.data?.error?.message;
    if (message) return message;
  }
  return 'Couldn’t reach the server. Check your connection and try again.';
}

/**
 * Whether no one is signed in because their session expired (rather than because they never signed
 * in, or signed out): only then does signing in again go back to the page they were on.
 */
export function sessionExpired(): boolean {
  return expired;
}

function sessionEnded(error: unknown): boolean {
  return (
    isAxiosError<{ error?: { code?: string } }>(error) &&
    error.response?.data?.error?.code === 'SESSION_EXPIRED'
  );
}

/** Where to go after signing in: a page of this app (not another site), else home. */
export function afterSignIn(redirect: string | undefined): string {
  return redirect?.startsWith('/') && !redirect.startsWith('//') ? redirect : '/';
}

let leaving = false;

// A request turned away because no one is signed in any more goes to the sign-in page: when the
// session expired, it comes back here after; when they signed out (in another tab), home. The
// first decides: the others in flight were turned away after it had cleared the session's cookie.
api.interceptors.response.use(undefined, (error: unknown) => {
  const url = isAxiosError(error) ? (error.config?.url ?? '') : '';
  if (
    isAxiosError(error) &&
    error.response?.status === 401 &&
    !url.startsWith('/api/auth/') &&
    !leaving
  ) {
    leaving = true;
    const here = `${window.location.pathname}${window.location.search}${window.location.hash}`;
    window.location.assign(
      sessionEnded(error) ? `/login?redirect=${encodeURIComponent(here)}` : '/login',
    );
  }
  return Promise.reject(error);
});
