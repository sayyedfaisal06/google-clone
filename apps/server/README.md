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

Error responses look like:

```json
{ "error": { "message": "Route GET /nope not found", "code": "NOT_FOUND", "requestId": "…" } }
```

## Adding routes

Create a router in `src/routes/` and mount it in `src/app.ts` where marked. Express 5 forwards errors from async handlers automatically, so `throw new HttpError(400, '…', 'CODE')` is enough.

## Notes for production

- Rate limiting uses an in-memory store. With more than one instance, switch to a shared store such as `rate-limit-redis`.
- Set `TRUST_PROXY` to the number of proxies in front of the app, or every client will appear to share the proxy's IP.
