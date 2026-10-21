import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createRouter, RouterProvider } from '@tanstack/react-router';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';
import { routeTree } from './routeTree.gen.ts';

const queryClient = new QueryClient();

const router = createRouter({
  routeTree,
  context: { queryClient },
  defaultPreload: 'intent',
  // Let TanStack Query decide when preloaded data is stale instead of the router's own cache.
  defaultPreloadStaleTime: 0,
  // Not in a spreadsheet: the page doesn't scroll there, and restoring would put back the sheet
  // tabs' old scroll position each time the shown sheet (`gid`) changes in the URL.
  scrollRestoration: ({ location }) => !location.pathname.startsWith('/spreadsheets/'),
});

declare module '@tanstack/react-router' {
  interface Register {
    router: typeof router;
  }
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>
  </StrictMode>,
);
