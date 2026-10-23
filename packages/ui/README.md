# @spreedsheet-ai/ui

What the apps share, as TypeScript and CSS sources that each app's Vite build compiles (there's no build step here). Import each piece by its path:

| Import                             | What it is                                                                                                            |
| ---------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| `@spreedsheet-ai/ui/api`           | The axios client for the API server (`VITE_API_URL`, from the app's `.env`)                                           |
| `@spreedsheet-ai/ui/auth`          | Signing up, in and out; who is signed in; going to sign in when a session ends                                        |
| `@spreedsheet-ai/ui/user`          | The account signed in, and people's colours and initials                                                              |
| `@spreedsheet-ai/ui/AuthPage`      | The sign-in and sign-up pages (given the app's name and logo)                                                         |
| `@spreedsheet-ai/ui/AccountButton` | The account menu: email, name others see, Sign out                                                                    |
| `@spreedsheet-ai/ui/Icon`          | Material Symbols icons (`icon-paths` has their paths)                                                                 |
| `@spreedsheet-ai/ui/base.css`      | The tokens and a reset (text, headings, controls, links, focus, scrollbars), imported first by each app's `index.css` |
| `@spreedsheet-ai/ui/tokens.css`    | Just the design tokens (colours, type, spacing, …)                                                                    |

An app depends on it with `"@spreedsheet-ai/ui": "workspace:*"`. `pnpm typecheck` checks it on its own too.
