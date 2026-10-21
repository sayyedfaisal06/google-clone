# AGENTS.md

Instructions for AI coding agents working in this repository.

## Scope: do only what is asked

This is the most important rule in this file.

- Do exactly what the user asks, and nothing more.
- Do not create files, folders, components, routes, features, tests, scripts, configs or docs on your own initiative.
- Do not add or upgrade dependencies, refactor, rename or "clean up" code the user did not ask you to touch.
- Do not commit, push, create branches or open PRs unless the user explicitly asks.
- If you think something else is needed (a missing test, a related fix, a better approach), say so in your reply and wait. Do not do it.
- If a request is ambiguous, ask before acting.

## Documentation

Read the relevant file before working in that area. Do not create new `.md` files unless asked.

| File                                                                         | What it covers                                                                                                                                                                                                        |
| ---------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [docs/GOOGLE_SHEETS_GRID_INTERNALS.md](docs/GOOGLE_SHEETS_GRID_INTERNALS.md) | Reverse-engineering report on the Google Sheets web grid: canvas rendering, virtualization, column/row resizing, keyboard navigation, selection, drag (fill/move/freeze), copy/paste, merged cells, commands and undo |
| [docs/GOOGLE_SHEETS_DATA_SYNC.md](docs/GOOGLE_SHEETS_DATA_SYNC.md)           | Google Sheets data flow: initial load, edit-to-save path, real-time sync between viewers, refresh/reload behaviour, request and message reference                                                                     |
| [apps/web/README.md](apps/web/README.md)                                     | Web app (Vite + React + TypeScript): scripts                                                                                                                                                                          |
| [apps/server/README.md](apps/server/README.md)                               | API server (Express 5 + TypeScript): setup, env vars, middleware stack, error format, how to add routes                                                                                                               |

`docs/windows-probe.zip` holds the probe scripts used to gather evidence for the two Google Sheets reports. Leave it as is.

## Repository layout

pnpm workspace (`pnpm-workspace.yaml`: `apps/*`, `packages/*`).

```
apps/web/       Vite + React 19 + TypeScript frontend (@spreedsheet-ai/web)
apps/server/    Express 5 + TypeScript API server (@spreedsheet-ai/server)
packages/       Shared packages (empty)
docs/           Reference material (see table above)
```

## Commands

Run from the repo root. Use `pnpm` only (not npm or yarn). Node 24.

| Command                                    | Purpose                                      |
| ------------------------------------------ | -------------------------------------------- |
| `pnpm dev`                                 | Run all apps in dev mode                     |
| `pnpm --filter @spreedsheet-ai/web dev`    | Run only the web app (http://localhost:5173) |
| `pnpm --filter @spreedsheet-ai/server dev` | Run only the server (http://localhost:4000)  |
| `pnpm build`                               | Build all apps                               |
| `pnpm typecheck`                           | Type-check all apps                          |
| `pnpm test`                                | Run all tests                                |
| `pnpm lint` / `pnpm lint:fix`              | ESLint (root config covers every app)        |
| `pnpm format` / `pnpm format:check`        | Prettier                                     |

After changing code, run `pnpm lint`, `pnpm typecheck` and `pnpm test` and report the results.

## Conventions

- TypeScript strict mode everywhere. Prefer `import type` for type-only imports (enforced by lint).
- Formatting is Prettier's job: single quotes, semicolons, trailing commas, 100-column lines. Don't hand-format.
- ESLint and Prettier config live at the repo root only. Don't add per-app configs.
- Server: ESM with `.js` import extensions (NodeNext). Throw `HttpError` for HTTP errors; mount new routers in `apps/server/src/app.ts`.
- Match the style, naming and comment density of the surrounding code.
- Commit messages follow Conventional Commits (`feat:`, `fix:`, `chore:` …); commitlint enforces this in a git hook. Never bypass hooks with `--no-verify`.
