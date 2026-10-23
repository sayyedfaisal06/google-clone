# @spreedsheet-ai/server

Express 5 + TypeScript API server.

## Getting started

```sh
cp .env.example .env
pnpm --filter @spreedsheet-ai/server dev
```

The server listens on `http://localhost:4000` by default. `GET /health` returns `200` when it's up.

## Scripts

| Script       | Description                         |
| ------------ | ----------------------------------- |
| `dev`        | Start with hot reload (`tsx watch`) |
| `build`      | Compile to `dist/`                  |
| `start`      | Run the compiled server             |
| `typecheck`  | Type-check without emitting         |
| `test`       | Run tests once (Vitest + Supertest) |
| `test:watch` | Run tests in watch mode             |

## What's included

| Concern           | Implementation                                                                                 |
| ----------------- | ---------------------------------------------------------------------------------------------- |
| Config            | `src/config/env.ts`: env vars validated with zod; the process exits on invalid config          |
| Security headers  | `helmet`                                                                                       |
| CORS              | `cors`, restricted to `CORS_ORIGINS`, credentials allowed                                      |
| Rate limiting     | `express-rate-limit` per IP, standard `RateLimit` headers, `/health` exempt                    |
| Body parsing      | JSON and urlencoded, capped at `BODY_LIMIT`                                                    |
| Compression       | `compression`                                                                                  |
| Logging           | `pino` + `pino-http`: JSON in production, pretty in development, auth/cookie redacted          |
| Request IDs       | `X-Request-Id`: reuses the incoming header or generates a UUID; included in errors             |
| Errors            | Throw `HttpError` from handlers; consistent JSON error shape; 5xx details hidden in production |
| Graceful shutdown | Drains connections on `SIGTERM`/`SIGINT`, force-exits after `SHUTDOWN_TIMEOUT_MS`              |
| Proxy support     | `TRUST_PROXY` hop count so client IPs and rate limiting work behind a load balancer            |
| Storage           | SQLite through `node:sqlite`, in the file at `DATABASE_PATH` (`:memory:` for none)             |
| Accounts          | Email and password (scrypt), sessions in an httpOnly cookie; see [Accounts](#accounts)         |

Error responses look like:

```json
{ "error": { "message": "Route GET /nope not found", "code": "NOT_FOUND", "requestId": "…" } }
```

## Accounts

People sign up and in with an email and password; everything else under `/api/` needs someone signed in: `401 UNAUTHENTICATED` without a session cookie, or `401 SESSION_EXPIRED` when its session has ended (the web app then brings them back to that page once they sign in again; otherwise signing in goes home). Under `/api/auth`:

| Route             | What it does                                                                               |
| ----------------- | ------------------------------------------------------------------------------------------ |
| `POST /signup`    | Make an account (`name`, `email`, `password` of 8+ characters) and sign in; `409` if taken |
| `POST /login`     | Sign in (`email`, `password`); `401 INVALID_CREDENTIALS` if either is wrong                |
| `POST /logout`    | Sign out (ends the session)                                                                |
| `GET`/`PATCH /me` | Who is signed in; change their `name` (what others see)                                    |

- Passwords are hashed with scrypt (`node:crypto`). A session is a random token in the `sid` cookie (httpOnly, `SameSite=Lax`, `Secure` in production), kept as a SHA-256 hash for 30 days (`src/auth/`). The cookie itself is kept longer than its session, so an ended session can be told apart from no one having signed in.
- Sign-up and sign-in attempts are limited per IP (`AUTH_RATE_LIMIT_MAX` per minute).
- The cookie is sent only where the web app and the API are the same site (same domain, or its subdomains; any port on `localhost`).
- Each account reaches its own spreadsheets and those shared with it (see [Sharing](#sharing)). The first account made gets the spreadsheets made before there were accounts.
- Each account reaches only its own documents (see [Documents API](#documents-api)).
- In a router mounted behind `requireUser(users)` (`src/middleware/auth.ts`), `userOf(res)` is who is signed in.

## Spreadsheets API

Under `/api/spreadsheets`, with its own rate limit (`API_RATE_LIMIT_MAX` per minute) and body limit (`API_BODY_LIMIT`), since saves come often and snapshots can be large. The server doesn't read spreadsheets: it orders clients' changes into revisions and keeps the snapshots they upload (see `src/spreadsheets/`). Each route reaches only spreadsheets the signed-in account has access to (any other is `404`) and does only what its role allows (`403 FORBIDDEN` otherwise; see [Sharing](#sharing)). Who made a change, a version or a selection comes from the session.

| Route                                     | What it does                                                                          |
| ----------------------------------------- | ------------------------------------------------------------------------------------- |
| `GET /`, `POST /`                         | List yours, those shared with you and those opened by link; create one                |
| `GET /:id`                                | Load one: its latest snapshot and the changes saved since                             |
| `PATCH /:id`, `DELETE /:id`               | Rename, delete                                                                        |
| `POST /:id/save`                          | Save bundles of changes on top of `baseRevision`; `409` if someone saved first        |
| `GET /:id/events`                         | Server-Sent Events: saved changes (event id = revision), title, presence              |
| `POST /:id/presence`                      | Tell the others where this session has selected                                       |
| `PUT /:id/snapshot`                       | Upload the spreadsheet as of a revision; adds a version every 10 minutes              |
| `PUT`/`GET /:id/thumbnail`                | Upload (PNG) or get the picture on the spreadsheet's card on the home page            |
| `GET`/`POST /:id/versions`                | List versions, name the current one                                                   |
| `GET /:id/versions/:versionId`            | A version's snapshot                                                                  |
| `GET /:id/sharing`                        | Who has access: the owner, people by email and role, and the link's role              |
| `PUT`/`DELETE /:id/sharing/people/:email` | Share with someone (`{ "role" }`), change their role, or stop sharing                 |
| `PUT /:id/sharing/link`                   | What anyone with the link may do: `{ "role": "viewer" \| … }`, or `null` (Restricted) |

## Documents API

Under `/api/documents` (the doc app), with the same rate and body limits as the spreadsheets, and the same design: the server doesn't read documents, it orders clients' bundles of mutations into revisions (as Docs' `/save`; see [docs/GOOGLE_DOCS_DATA_SYNC.md](../../docs/GOOGLE_DOCS_DATA_SYNC.md)) and keeps the snapshots they upload (`src/documents/`). A document belongs to the account that made it; any other account gets `404`. Its event streams go through a `Hub` of their own.

| Route                       | What it does                                                                     |
| --------------------------- | -------------------------------------------------------------------------------- |
| `GET /`, `POST /`           | List yours; create one ("Untitled document" unless given a `title`)              |
| `GET /:id`                  | Load one: its latest snapshot and the changes saved since                        |
| `PATCH /:id`, `DELETE /:id` | Rename, delete                                                                   |
| `POST /:id/save`            | Save bundles of mutations on top of `baseRevision`; `409` if someone saved first |
| `GET /:id/events`           | Server-Sent Events: saved changes (event id = revision), title, presence         |
| `POST /:id/presence`        | Tell the others where this session has selected                                  |
| `PUT /:id/snapshot`         | Upload the document as of a revision                                             |
| `PUT`/`GET /:id/thumbnail`  | Upload (PNG) or get the picture on the document's card on the home page          |

## Sharing

As in Sheets, the owner shares a spreadsheet with people by email (before or after they have an account) and with anyone who has its link (anyone signed in, since every route needs an account). Someone's access is the most of their own role and the link's:

| Access    | May                                                                                                         |
| --------- | ----------------------------------------------------------------------------------------------------------- |
| Viewer    | Load it, follow edits and others' selections, show their own selection                                      |
| Commenter | Also save changes that are only comments (each operation is checked)                                        |
| Editor    | Also save any change, rename it, upload snapshots and pictures, use the version history, see who has access |
| Owner     | Also delete it and change who has access                                                                    |

When the sharing changes, everyone with the spreadsheet open gets an `access` event with their access now (`null`: none, and their event stream ends); the web app then opens it afresh. A spreadsheet opened by its link stays on that person's home page while the link still lets them in.

## Link previews

`GET /api/link-preview?url=…` (signed in) returns a web page's title and icon, `{ "title": "…", "icon": "data:image/png;base64,…" }` (either may be `null`), which a link's card in a spreadsheet shows. Since the server visits the pages people link to, it only reads public pages:

- `http`/`https` on the default ports, with no user name or password; anything else is `400 INVALID_URL`
- a host that is (or resolves to, or redirects to) this machine, a private network, link-local (cloud metadata) or another special-purpose address is `403 URL_NOT_ALLOWED`; the connection goes to the address that was checked
- at most 3 redirects, 5 s per request, 512 KB of a page and 64 KB of an icon; previews are kept in memory for an hour

It has its own rate limit (`LINK_PREVIEW_RATE_LIMIT_MAX` per minute) and is turned off with `LINK_PREVIEWS=false` (the route is then `404`, and cards show just the address).

## Adding routes

Create a router in `src/routes/` and mount it in `src/app.ts` where marked. Express 5 forwards errors from async handlers automatically, so `throw new HttpError(400, '…', 'CODE')` is enough.

## Notes for production

- Rate limiting uses an in-memory store. With more than one instance, switch to a shared store such as `rate-limit-redis`.
- Set `TRUST_PROXY` to the number of proxies in front of the app, or every client will appear to share the proxy's IP.
