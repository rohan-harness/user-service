# user-service

A small **mock** User Service used to demo OpenAPI-driven tooling. It exposes a
rich REST API (users + posts) backed by an **external PostgreSQL database**, and
ships a complete `openapi.yaml` describing that API.

> The database is **not** provisioned alongside the app. You point the service
> at an existing Postgres instance via the `DATABASE_URL` environment variable.

The repo also wires up a GitHub Action that runs the **API Inspector CLI**
against the spec and publishes an HTML report.

## API surface

| Method | Path | Description |
| ------ | ---- | ----------- |
| GET | `/health` | Liveness probe |
| GET | `/users` | List users (filter: `role`, `status`, `q`; sort: `sort`; paginate: `limit`, `offset`) |
| POST | `/users` | Create a user |
| GET | `/users/{userId}` | Get a user |
| PUT | `/users/{userId}` | Replace a user |
| PATCH | `/users/{userId}` | Partially update a user |
| DELETE | `/users/{userId}` | Delete a user (cascades to posts) |
| GET | `/users/{userId}/posts` | List a user's posts |
| GET | `/posts` | List posts (filter: `published`, `tag`) |
| POST | `/posts` | Create a post |
| GET | `/posts/{postId}` | Get a post |
| PUT | `/posts/{postId}` | Replace a post |
| DELETE | `/posts/{postId}` | Delete a post |

## Database

The service requires an external Postgres database. Reference DDL and seed data
live in `schema.sql` and `seed.sql` — the app does **not** apply them for you.

```bash
export DATABASE_URL="postgres://user:pass@your-db-host:5432/user_service"
psql "$DATABASE_URL" -f schema.sql
psql "$DATABASE_URL" -f seed.sql
```

If `DATABASE_URL` is unset the service still **boots**, but every DB-backed
route responds with `503 database_unavailable`. `GET /health` reports
`"database": "configured" | "unconfigured"` so you can tell the difference.

## Entitlements service

The service also depends on an **external entitlements service**, supplied via
`ENTITLEMENTS_URL`. Every API request is gated on a live call to it: the
upstream must respond `200` with a JSON body of the exact shape
`{ "status": "ok" }`. Anything else — URL unset, host unreachable, non-200
status, non-JSON body, or a body without `status: "ok"` — fails the request
immediately with `503 entitlements_unavailable`.

The meta endpoints `GET /health` and `GET /openapi.yaml` are exempt, so the
service is observably up even when the dependency is unavailable. `GET /health`
reports `"entitlements": "configured" | "unconfigured"`.

```bash
export ENTITLEMENTS_URL="https://entitlements.your-host/check"
# Optional: override the gate timeout (default 3000ms)
export ENTITLEMENTS_TIMEOUT_MS=3000
```

## Run locally

```bash
npm install
export DATABASE_URL="postgres://user:pass@your-db-host:5432/user_service"
export ENTITLEMENTS_URL="https://entitlements.your-host/check"
npm start
# in another shell:
curl localhost:3000/health
curl localhost:3000/users
```

The running service also serves its own spec at `GET /openapi.yaml`.

## API Inspector GitHub Action

The workflow at `.github/workflows/api-inspector.yml` runs on pushes/PRs that
touch `openapi.yaml`. It:

1. Downloads the (private, not-yet-public) `api-inspector-cli` binary from a
   GitHub **Release asset** on this repo.
2. Runs it against `openapi.yaml`, exporting `report.html`.
3. Uploads the report as a build artifact.

### Required setup

- **Secret** `TRACEABLE_API_INSPECTOR_LICENSE` — the CLI reads its license from
  this environment variable. Add it under
  *Settings → Secrets and variables → Actions*.
- **Release asset** — the linux/amd64 binary uploaded to a release tagged
  `api-inspector-cli` (asset name `api-inspector-cli`).

```bash
# upload the binary once (linux/amd64):
gh release create api-inspector-cli /path/to/api-inspector-cli \
  --title "API Inspector CLI (beta)" --notes "Internal beta binary" --prerelease
```
