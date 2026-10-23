# @spreedsheet-ai/suite

React + TypeScript app built with Vite, with TanStack Router (file-based routes in `src/routes/`), TanStack Query and axios. It links to the other apps (`src/apps.ts`). The dev server runs on http://localhost:5173, the way into the apps.

## Setup

```sh
cp .env.example .env
```

| Variable               | What it is                                                          |
| ---------------------- | ------------------------------------------------------------------- |
| `VITE_SPREADSHEET_URL` | Where the spreadsheet app is (`apps/spreadsheet`, port 5175 in dev) |
| `VITE_DOC_URL`         | Where the doc app is (`apps/doc`, port 5174 in dev)                 |

## Scripts

Run from the repo root with `pnpm --filter @spreedsheet-ai/suite <script>`, or from this directory with `pnpm <script>`.

| Script      | Description                           |
| ----------- | ------------------------------------- |
| `dev`       | Start the Vite dev server             |
| `build`     | Type-check and build for production   |
| `preview`   | Serve the production build locally    |
| `typecheck` | Run the TypeScript compiler (no emit) |

Linting and formatting are configured at the repo root (`pnpm lint`, `pnpm format`).
