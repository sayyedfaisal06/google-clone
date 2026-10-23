import { createFileRoute, redirect } from '@tanstack/react-router';
import { AuthPage } from '@spreedsheet-ai/ui/AuthPage';
import { loadUser } from '@spreedsheet-ai/ui/auth';

import { Logo } from '../components/Logo.tsx';

/** Make an account, with a name, an email and a password; then it's home. */
export const Route = createFileRoute('/signup')({
  beforeLoad: async () => {
    if (await loadUser()) throw redirect({ to: '/' });
  },
  component: function Signup() {
    return <AuthPage mode="signup" appName="Spreadsheets" logo={<Logo size={48} />} />;
  },
});
