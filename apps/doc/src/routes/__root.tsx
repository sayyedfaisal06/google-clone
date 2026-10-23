import type { QueryClient } from '@tanstack/react-query';
import { createRootRouteWithContext, Outlet, redirect } from '@tanstack/react-router';
import { loadUser, sessionExpired } from '@spreedsheet-ai/ui/auth';

export interface RouterContext {
  queryClient: QueryClient;
}

/**
 * Pages for someone not signed in; every other page needs someone signed in (the same accounts as
 * the other apps). Signing in goes home, or, after a session expired, back to the page that was
 * being opened.
 */
const SIGN_IN_PATHS = new Set(['/login', '/signup']);

export const Route = createRootRouteWithContext<RouterContext>()({
  beforeLoad: async ({ location }) => {
    const user = await loadUser();
    if (!user && !SIGN_IN_PATHS.has(location.pathname)) {
      throw redirect({
        to: '/login',
        search: sessionExpired() ? { redirect: location.href } : {},
      });
    }
  },
  component: Outlet,
});
