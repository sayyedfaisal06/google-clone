# @spreedsheet-ai/doc

React + TypeScript app built with Vite, with TanStack Router (file-based routes in `src/routes/`), TanStack Query and axios. It's a document editor built as Google Docs is (see [docs/GOOGLE_DOCS_EDITOR_INTERNALS.md](../../docs/GOOGLE_DOCS_EDITOR_INTERNALS.md) and [docs/GOOGLE_DOCS_DATA_SYNC.md](../../docs/GOOGLE_DOCS_DATA_SYNC.md)): the home page lists your documents (laid out as the spreadsheet app's), and each opens at `/document/d/<id>/edit`, saved to the API server and kept in sync live between everyone who has it open. It signs in with the same accounts, using the shared `@spreedsheet-ai/ui` package. The dev server runs on http://localhost:5174.

## How the editor works

| Where                     | What                                                                                                                                                                                                               |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `src/editor/model.ts`     | The document: one string (`\u0003` section start, `\n` paragraph marks), a text style per character, a paragraph style per mark and a document style (margins); changed only by mutations, each returning its undo |
| `src/editor/mutations.ts` | The mutations, in Docs' wire format: `is` (insert), `ds` (delete), `as` (apply a text or paragraph style)                                                                                                          |
| `src/editor/transform.ts` | Operational transformation of mutations against each other, with priority settling ties                                                                                                                            |
| `src/editor/layout.ts`    | Measuring with canvas, breaking paragraphs into lines, lists, putting lines on Letter pages; caret, selection and hit testing                                                                                      |
| `src/editor/render.ts`    | Painting a page on a canvas: selections, highlights, text, underlines, list markers                                                                                                                                |
| `src/editor/view.ts`      | The pages on screen (only those near the viewport have a canvas), the caret, others' carets, and the hidden textarea that takes keys, IME input and the clipboard                                                  |
| `src/editor/ruler.ts`     | The ruler over the pages: dragging its margins' edges sets the page margins, and its markers the selected paragraphs' left, first-line and right indents (View > Show ruler hides it)                              |
| `src/editor/editor.ts`    | Every command (typing, deleting, formatting, lists, …), the selection, and undo and redo, which follow others' changes                                                                                             |
| `src/editor/clipboard.ts` | Copying as plain text and HTML (carrying the exact slice), pasting it back or reading other apps' HTML                                                                                                             |
| `src/lib/sync.ts`         | Saving (one bundle every 200 ms, one save at a time) and applying others' changes, transformed past this session's unsaved ones                                                                                    |
| `src/components/`         | The home page, and the editor's header, menus and toolbar                                                                                                                                                          |

## Setup

```sh
cp .env.example .env
```

`VITE_API_URL` is the API server (`apps/server`), which must allow this app's address in its `CORS_ORIGINS`.

## Scripts

Run from the repo root with `pnpm --filter @spreedsheet-ai/doc <script>`, or from this directory with `pnpm <script>`.

| Script      | Description                           |
| ----------- | ------------------------------------- |
| `dev`       | Start the Vite dev server             |
| `build`     | Type-check and build for production   |
| `preview`   | Serve the production build locally    |
| `typecheck` | Run the TypeScript compiler (no emit) |

Linting and formatting are configured at the repo root (`pnpm lint`, `pnpm format`).
