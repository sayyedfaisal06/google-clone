import { createFileRoute } from '@tanstack/react-router';

import { Home } from '../components/Home.tsx';

/** The home page: the suite's apps, to go to. */
export const Route = createFileRoute('/')({
  component: Home,
});
