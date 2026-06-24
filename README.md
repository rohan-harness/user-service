# user-service

A small **mock** User Service used to demo OpenAPI-driven tooling. It exposes a
rich REST API (users + posts) backed by an in-memory store, and ships a complete
`openapi.yaml` describing that API.

The repo also wires up a GitHub Action that runs the **API Inspector CLI**
against the spec and publishes an HTML report.

## API surface

| Method | Path | Description |
| ------ | ---- | ----------- |
| GET | `/health` | Liveness probe |
| GET | `/users` | List users (filter: `role`, `status`, `q`; paginate: `limit`, `offset`) |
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

## Run locally

```bash
npm install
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
