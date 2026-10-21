import type { QueryClient } from '@tanstack/react-query';
import { createRootRouteWithContext, Outlet } from '@tanstack/react-router';

import { AppLayout } from '../components/AppLayout.tsx';
import { WorkbookProvider } from '../components/WorkbookProvider.tsx';

export interface RouterContext {
  queryClient: QueryClient;
}

export const Route = createRootRouteWithContext<RouterContext>()({
  component: RootComponent,
});

function RootComponent() {
  return (
    <WorkbookProvider>
      <AppLayout>
        <Outlet />
      </AppLayout>
    </WorkbookProvider>
  );
}
