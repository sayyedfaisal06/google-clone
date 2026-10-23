import { createFileRoute, redirect } from '@tanstack/react-router';
import { AuthPage } from '@spreedsheet-ai/ui/AuthPage';
import { afterSignIn, loadUser } from '@spreedsheet-ai/ui/auth';

import { Logo } from '../components/Logo.tsx';

/**
 * Sign in, with an email and password; `redirect` is the page to go back to (where someone was
 * when their session expired), else it's home.
 */
export const Route = createFileRoute('/login')({
  validateSearch: (search: Record<string, unknown>): { redirect?: string } =>
    typeof search.redirect === 'string' ? { redirect: search.redirect } : {},
  beforeLoad: async ({ search }) => {
    if (await loadUser()) throw redirect({ href: afterSignIn(search.redirect) });
  },
  component: function Login() {
    const { redirect: to } = Route.useSearch();
    return <AuthPage mode="login" appName="Spreadsheets" logo={<Logo size={48} />} redirect={to} />;
  },
});
