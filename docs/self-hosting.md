# Self-hosting Meshboard

Run Meshboard on your own server: boards are kept in a database of its own, people sign in with the
accounts they already have, and a board is there for whoever opens it, even when nobody else is
online. The design and its reasons are in [design/self-hosted.md](design/self-hosted.md).

The public site (GitHub Pages) doesn't change: it stays peer to peer, without accounts or a server.

## Quick start

```bash
docker run -p 8080:8080 -v meshboard:/data -e MESHBOARD_URL=http://localhost:8080 ghcr.io/andrianleah/meshboard
```

Open <http://localhost:8080>, type your name, and create a board. Data is kept in the `meshboard`
volume (SQLite). Without Docker, from a clone of the repository:

```bash
npm ci && npm run build && MESHBOARD_URL=http://localhost:8080 npm run server
```

For a company, [`deploy/compose.postgres.yml`](../deploy/compose.postgres.yml) runs Meshboard with
its own Postgres and OpenID Connect sign-in. Put it behind your HTTPS reverse proxy.

## What it touches in your systems

Only sign-in. Meshboard keeps everything else in **its own database**: a SQLite file in `/data`, or a
Postgres database that only it uses, with a user that has no rights anywhere else. It never reads
or writes your other databases. The API and outgoing webhooks are there for your systems to reach
Meshboard, and do nothing until you set them up.

## Settings

Environment variables, checked at startup: a missing or wrong one stops the server with a message
naming it (`docker run … meshboard node server/src/cli.ts check-config` checks them on their own).

| Variable                                            | Default                                       | What it's for                                                                                                    |
| --------------------------------------------------- | --------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `MESHBOARD_URL`                                     | required                                      | The public address, with a path if it's not at the root. Links, sign-in redirects and the Origin check use it   |
| `ORG_NAME`                                          | `your organisation`                           | Shown as "Everyone at …"                                                                                         |
| `PORT`, `HOST`                                      | `8080`, `0.0.0.0`                             |                                                                                                                  |
| `DATA_DIR`                                          | `/data` in the image                          | The SQLite file and the generated session secret                                                                 |
| `DATABASE_URL`                                      | empty: SQLite                                 | `postgres://…` to a database only Meshboard uses                                                                 |
| `SESSION_SECRET`                                    | generated into `DATA_DIR`                     | 32 characters or more. Set it when you run more than one instance                                                |
| `SESSION_DAYS`                                      | `30`                                          | How long a sign-in lasts                                                                                         |
| `AUTH`                                              | `none`                                        | `none`, `oidc`, `proxy` or `webhook` (below)                                                                     |
| `ADMIN_EMAILS`, `ADMIN_GROUP`                       | none                                          | Admins see and manage every board                                                                                |
| `ALLOWED_GROUP`, `OIDC_ALLOWED_DOMAINS`             | none                                          | Only this group, or verified emails in these domains, may sign in                                               |
| `DEFAULT_ACCESS`                                    | `org_edit`                                    | New boards: `members` (only people added), `org_view` or `org_edit`                                              |
| `TRUSTED_PROXIES`                                   | none                                          | Addresses (CIDR) of your reverse proxy or gateway: their `X-Forwarded-For` is used for rate limits               |
| `WEBHOOK_URL`, `WEBHOOK_SECRET`                     | none                                          | Where board events go, and the key that signs them                                                               |
| `MAX_BOARD_BYTES`, `MAX_MESSAGE_BYTES`              | `20000000`, `2000000`                         | The largest board kept, and the largest live-sync message                                                        |
| `ALLOW_HTTP`                                        | `false`                                       | `MESHBOARD_URL` must be https unless it's `localhost`; `true` allows plain http on a private test network only |

## Signing in

**`AUTH=none`.** People type a name. Anyone who can reach the server can sign in and sees every
board shared with everyone, so use it for a trial, or for a small team on a private network.

**Who may sign in at all.** With a sign-in service, `ALLOWED_GROUP` admits only the members of one
group, and `OIDC_ALLOWED_DOMAINS` (comma-separated) only verified emails in those domains: set one
of them when your provider lets outsiders sign in (a public Google app, self sign-up).

**`AUTH=oidc`.** Okta, Entra ID, Google Workspace, Keycloak, Auth0, Authentik, Zitadel… Register a
web application with the redirect URI `https://<your address>/auth/callback`, then set
`OIDC_ISSUER`, `OIDC_CLIENT_ID` and `OIDC_CLIENT_SECRET`. `OIDC_SCOPES` defaults to
`openid profile email`; `OIDC_GROUPS_CLAIM` names the claim that lists someone's groups (for
sharing with a group and `ADMIN_GROUP`). An email counts only when the provider marks it verified
(`email_verified: true`); some providers leave that out, so with them use `ADMIN_GROUP` rather than
`ADMIN_EMAILS`. A provider that only speaks SAML can sit behind a broker such as Keycloak.

**`AUTH=proxy`.** Your SSO gateway (oauth2-proxy, Pomerium, Cloudflare Access, nginx
`auth_request`…) signs people in and passes who they are in headers. Set `TRUSTED_PROXIES` to the
gateway's addresses: headers from anywhere else are ignored. `X-Forwarded-User` (a stable id) is
required, and its name can be changed with `PROXY_USER_HEADER`; `PROXY_EMAIL_HEADER`,
`PROXY_NAME_HEADER` and `PROXY_GROUPS_HEADER` (comma-separated) are read only when you set them.
**The gateway must set or remove every one of these headers on every request**: one it passes
through from the browser lets anyone claim to be anyone. Meshboard must not be reachable around
the gateway.

**`AUTH=webhook`.** Your own sign-in service tells Meshboard who a request belongs to. Set
`AUTH_WEBHOOK_URL` (https) and `AUTH_WEBHOOK_SECRET` (16 characters or more). Meshboard sends:

```http
POST /meshboard/whoami
Content-Type: application/json
X-Meshboard-Timestamp: 1795536000
X-Meshboard-Signature: sha256=<hex HMAC-SHA256 of "<timestamp>.<body>" with the secret>

{"headers":{"cookie":"your_session=…","authorization":"Bearer …"}}
```

It forwards only the `Cookie` (without Meshboard's own) and `Authorization` headers, so your
session cookie must reach Meshboard: run it on a subdomain your cookie covers. Answer `200` with
`{"id": "…", "name": "…", "email": "…", "groups": ["…"]}`, or `401`. Answers are kept for a
minute. Check the signature and reject timestamps older than five minutes. To link from your app
instead, send people to `/auth/token?token=<one-time token>&returnTo=/b/<id>`: Meshboard posts
`{"token": "…"}` the same way and starts its own session.

## Images

An image on a board is an address: Meshboard never stores files. People paste an image's https
address, drop a picture, or use the **Image** button. To add files, point Meshboard at an upload
endpoint you already have (your storage, your CDN, an internal service): the app sends the file
there and a **converter** reads the image's address from the answer.

| Variable                                  | Default            | What it's for                                                                                     |
| ----------------------------------------- | ------------------ | ------------------------------------------------------------------------------------------------- |
| `UPLOAD_URL`                              | none: no uploads   | The endpoint (https). The file goes in a `multipart/form-data` request                             |
| `UPLOAD_METHOD`, `UPLOAD_FIELD`           | `POST`, `file`     | The method and the form field the file is sent in                                                 |
| `UPLOAD_URL_PATH`                         | empty              | The converter: where the address is in the JSON answer (`data.url`, `files.0.location`). Empty: the answer is the address itself, as text |
| `UPLOAD_WIDTH_PATH`, `UPLOAD_HEIGHT_PATH` | empty              | Where the picture's size is, if the answer has it (otherwise the browser measures it)              |
| `UPLOAD_CREDENTIALS`                      | `omit`             | `include` sends the browser's cookies for the endpoint's site, for storage behind your sign-in    |
| `UPLOAD_HEADERS`                          | none               | Extra headers as JSON (`{"X-Api-Key": "…"}`). Everyone who can open Meshboard can read them       |
| `UPLOAD_MAX_BYTES`                        | `10000000`         | The largest file sent                                                                            |
| `IMAGE_ORIGINS`                           | any https address  | The sites images may come from (`https://images.acme.example`), comma-separated                  |

For example, an endpoint that answers `{"data": {"url": "https://cdn.acme.example/a1b2.png"}}`
needs `UPLOAD_URL_PATH=data.url` and, to show only your pictures,
`IMAGE_ORIGINS=https://cdn.acme.example`. A relative address in the answer is read against
`UPLOAD_URL`.

- **The endpoint must allow Meshboard's site** (CORS: `Access-Control-Allow-Origin`, and
  `Access-Control-Allow-Credentials` with `UPLOAD_CREDENTIALS=include`). PNG, JPEG, GIF, WebP and
  AVIF files are sent; SVG files aren't.
- **Addresses are checked everywhere:** https only, no credentials in them, and only from
  `IMAGE_ORIGINS` when it's set. An image from any other site, added by an older app or a script,
  isn't loaded: the board shows a placeholder with the site's name, so that site never learns who
  is looking. The Content-Security-Policy allows the same sites and the endpoint, nothing else.
- **On the public site** (GitHub Pages), the same settings are repository variables with the same
  names (`UPLOAD_URL`, `IMAGE_ORIGINS`…): they're built into the page, so never put a secret in
  `UPLOAD_HEADERS` there.

## Who can open a board

A board has an owner, members (editors or viewers) and a general access: only the people added,
everyone at the organisation, or everyone in one group, who can view or edit. Viewers get a
read-only board, and the server ignores any change they send. The owner shares from the board's
**Share** button. Removing someone or changing the general access reconnects everyone on the board
with the new rights. Deleted boards stay in the owner's trash until deleted for good.

## API and tokens

The dashboard uses a JSON API under `/api/v1` (`boards`, `boards/:id`, `members`, `export`,
`import`, `star`, `restore`, `people`, `me`). Scripts can call it with a token, created where the
server runs:

```bash
docker exec meshboard node --disable-warning=ExperimentalWarning server/src/cli.ts token create --owner anna@acme.example --name reports --scopes boards:read --days 90
```

The token is shown once: send it as `Authorization: Bearer mbt_…`. It acts as its owner, narrowed
to its scopes (`boards:read`, `boards:write`). It can't open live sync, change who has access to a
board, or delete one for good: those stay with people in the app. `token list` and
`token revoke <id>` manage them.

## Webhooks

With `WEBHOOK_URL` set, Meshboard posts `board.created`, `board.updated` (at most once a minute per
board), `board.trashed`, `board.restored`, `board.deleted`, `member.added` and `member.removed`,
signed like the sign-in webhook and retried a few times. Skip event ids you've already seen.

## Running it

- **HTTPS** ends at your reverse proxy. It must pass WebSockets on `/sync` (with nginx:
  `proxy_http_version 1.1; proxy_set_header Upgrade $http_upgrade; proxy_set_header Connection "upgrade";`).
- **Backups** are the database's: copy `/data` (SQLite, best with the server stopped or with
  `sqlite3 .backup`), or back up the Postgres database as usual.
- **Upgrades:** pull the new image and restart. Migrations run at startup, forward only: an older
  version may not read boards edited since. When the way boards sync has changed, tabs left open stay
  offline until they're reloaded, then send the changes they kept.
- **Health:** `/healthz` (the process) and `/readyz` (the database) for Docker and Kubernetes.
- **Logs** are JSON lines on standard output, without board content, tokens or cookies.
- **One instance** is enough for most organisations: boards are kept in memory while open.
- **Limits:** a connection that sends too much too fast is disconnected. A board that reaches
  `MAX_BOARD_BYTES` still opens but only takes changes that make it smaller. The app then says that
  the changes aren't saved and offers to export the board, as it does when one change is larger than
  `MAX_MESSAGE_BYTES`. A board's size includes its history, which importing the exported file as a new
  board leaves out.
- **Sessions:** signing out closes that session's live connections; sign-in through a gateway or
  webhook is checked again every few hours.

## Developing it

```bash
MESHBOARD_URL=http://localhost:5173 PORT=8080 HOST=127.0.0.1 DATA_DIR=.data npm run server
MESHBOARD_SERVER=http://localhost:8080 npm run dev
```

Vite serves the app with hot reload and passes `/config.json`, `/api`, `/auth` and `/sync` to the
server. The server's tests are in `server/test/`; `TEST_DATABASE_URL=postgres://…` runs them on
Postgres (one file at a time: `--test-concurrency=1`).
