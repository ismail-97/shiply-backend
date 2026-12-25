# Deploying Shiply: Vercel and Railway

```
Browser ──► Vercel (frontend) ── /api/* rewritten ──► Railway: backend ──► Postgres, Redis (private network)
   └────────── live updates (WebSocket) go straight to ──► Railway: backend
                              files go straight to ──► Cloudflare R2        email: Loops
```

- **Vercel** runs the frontend. It forwards `/api/*` to the backend, so the sign-in cookie belongs to
  the frontend's own domain.
- **Railway** runs the backend, Postgres, Redis and a scheduled backup job.
- **Cloudflare R2** holds uploaded files (and the backups). **Loops** sends email.

## Before you start
- A domain you control, for example `app.example.com` (frontend) and `api.example.com` (backend).
- **Vercel Pro**: the free Hobby plan is for non-commercial use.
- A Railway account on a paid plan.
- Cloudflare R2: two private buckets, ideally in two different Cloudflare accounts: `live` for files
  and `backup` for the backups (see "Backups"). Each gets its own API token limited to that bucket
  (Object Read & Write).
- A Loops account with the four transactional emails (see `.env.example`).
- A [Healthchecks.io](https://healthchecks.io) account (free) for the backup monitors, and any uptime
  monitor for the health check.

### R2 live bucket CORS
The browser uploads and plays files straight from the bucket, so it needs this rule:

```json
[
  {
    "AllowedOrigins": ["https://app.example.com"],
    "AllowedMethods": ["GET", "PUT"],
    "AllowedHeaders": ["content-type"],
    "MaxAgeSeconds": 3600
  }
]
```

## Railway
Create one project with these services. Pick a region near your users (for Turkey and Egypt, the
Europe one) and put every service in it.

| Service | What it is | Settings |
| --- | --- | --- |
| `Postgres` | Railway's Postgres template | Nothing to change. |
| `Redis` | Railway's Redis template | Nothing to change. |
| `backend` | This repository | Root directory `/`. Railway reads `railway.json`: it builds the `Dockerfile`, runs the migrations before each start and checks `/health`. Add a custom domain `api.example.com`. |
| `backup` | This repository | Root directory `/backup`. Railway reads `backup/railway.json`: a job that runs daily at 03:15 UTC and exits. No public domain. |

Names matter below: the references use the service names `Postgres`, `Redis` and `backend`.

### Variables for `backend`
`PORT` is set by Railway. Passwords that go inside a URL must be letters and digits only
(`openssl rand -hex 24`).

| Variable | Value |
| --- | --- |
| `NODE_ENV` | `production` |
| `TRUST_PROXY` | `2` (Vercel, then Railway's own proxy) |
| `FRONTEND_URL` | `https://app.example.com` (no trailing path) |
| `APP_DB_PASSWORD` | a new password for the app's database role |
| `DATABASE_URL` | `postgresql://shiply_app:${{APP_DB_PASSWORD}}@${{Postgres.RAILWAY_PRIVATE_DOMAIN}}:5432/${{Postgres.PGDATABASE}}` |
| `DATABASE_MIGRATION_URL` | `${{Postgres.DATABASE_URL}}` |
| `REDIS_URL` | `${{Redis.REDIS_URL}}`. Optional: leave it out, and remove the `Redis` service, to run without Redis (see below) |
| `JWT_ACCESS_SECRET` | `openssl rand -base64 48` |
| `S3_ENDPOINT` | `https://<account-id>.r2.cloudflarestorage.com` |
| `S3_REGION` | `auto` |
| `S3_BUCKET`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` | the live bucket and its token |
| `LOOPS_API_KEY`, `LOOPS_TEMPLATE_VERIFY_EMAIL`, `LOOPS_TEMPLATE_RESET_PASSWORD`, `LOOPS_TEMPLATE_PASSWORD_CHANGED`, `LOOPS_TEMPLATE_INVITATION` | from Loops |

The app signs in as `shiply_app`, which cannot bypass row-level security. `DATABASE_MIGRATION_URL`
is the database owner and is used only by the pre-deploy step, but Railway gives it to the running
service too (see "Known limits").

### Variables for `backup`
| Variable | Value |
| --- | --- |
| `DATABASE_MIGRATION_URL` | `${{Postgres.DATABASE_URL}}` (the owner: the app role cannot see rows past row-level security) |
| `S3_ENDPOINT`, `S3_BUCKET`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` | the same as `backend`: `${{backend.S3_ENDPOINT}}` and so on |
| `BACKUP_S3_ENDPOINT`, `BACKUP_S3_BUCKET`, `BACKUP_S3_ACCESS_KEY_ID`, `BACKUP_S3_SECRET_ACCESS_KEY` | the backup bucket and its token |
| `HEALTHCHECK_DATABASE_URL`, `HEALTHCHECK_FILES_URL` | the ping URLs of two Healthchecks.io checks |

## Vercel
Import the frontend repository. These are read **at build time**, so changing one needs a redeploy:

| Variable | Value |
| --- | --- |
| `BACKEND_URL` | `https://api.example.com` |
| `NEXT_PUBLIC_SOCKET_URL` | `https://api.example.com` |
| `STORAGE_ORIGIN` | the R2 endpoint, `https://<account-id>.r2.cloudflarestorage.com` |

Add the domain `app.example.com`. Live updates only work on that domain: the backend allows sockets
from `FRONTEND_URL` and nothing else, so Vercel's preview URLs have no live chat.

## First deployment
1. Create the Railway project and the four services above, with their variables.
2. Deploy `backend`. Before it starts, Railway runs `scripts/setup-roles.mjs` (creates the
   `shiply_app` role) and `scripts/migrate.mjs up` (the schema).
3. Check `https://api.example.com/health/ready` answers `ok` for the database, Redis and storage.
4. Deploy the frontend on Vercel.
5. Run the `backup` service once by hand (Railway: Deploy / Run now) and check both monitors turn green.
6. Run through "After the first deployment".

## After the first deployment
These depend on how Vercel and Railway forward requests, so check them once on the real thing:
- **Visitor address.** Sign in with a wrong password from your phone, then look at the newest
  `login.failed` row in `audit_logs`: `ip` must be your phone's address. If it is a Vercel or Railway
  address, `TRUST_PROXY` is wrong, and everyone would share one rate-limit budget. If a header you
  invent shows up as the address, it is too high.
- **Large import.** Import a 30 to 40 MB WhatsApp zip. It goes through the Vercel rewrite, which has
  body-size limits that depend on the plan. If it fails, the upload has to go straight to the backend.
- **Live chat.** Open one shipment in two browsers; a message should appear in both without a reload.
- **Files.** Upload a picture to a shipment and send a video in the chat.

## Updating
Push to `main`: Railway and Vercel build and deploy by themselves. Migrations run before the new
backend starts, and the old one keeps serving until the new one passes `/health`. There is no
automatic rollback: redeploy the previous deployment from Railway or Vercel, and if a migration ran,
restore the database (see "Restoring").


## Running without Redis
Redis is optional. Leave `REDIS_URL` unset (or empty) and the backend starts without it, which saves
a service. Use it only with **one backend instance**:

| Feature | With Redis | Without Redis |
| --- | --- | --- |
| Sign-in checks | Cached for 30 s | Read from the database on every request (slower, never stale) |
| Rate limits | Shared, survive restarts | Counted in the process, reset on every deploy or restart |
| Live updates (chat, revoked sessions) | Reach every instance | Reach this instance only |
| Purge of unverified accounts | One instance does it, under a lock | Runs on each instance, so keep to one |
| `/health/ready` | Reports `redis` | No `redis` entry |

Adding Redis later is only a variable: set `REDIS_URL` and redeploy.
## Health and monitoring
- `GET /health`: the process answers. `GET /health/ready`: database, Redis (when configured) and storage are reachable
  (503 otherwise). Point an uptime monitor at `https://api.example.com/health/ready`.
- Logs: Railway's log view shows one JSON object per line. Railway does not alert you on errors, so
  the uptime monitor and the two backup monitors are what tell you something is wrong.

## Backups
Railway's Postgres is a database in a container on a disk. It is not a managed database with
point-in-time restore or an automatic standby, so our own backup job is the safety net.

| What | Where it goes |
| --- | --- |
| The database | A dump (`pg_dump`, checked with `pg_restore --list`, size compared after upload) in `dumps/` of the backup bucket, once a day |
| The uploaded files | `files/` in the backup bucket, once a day. Only added and updated: a file deleted from the live bucket stays in the backup |

Each part reports to its own Healthchecks.io check, which emails you when a ping is late, missing or
marked failed. The job exits with an error if either part failed.

### One-time setup
1. Create the backup bucket and token, and the two Healthchecks.io checks (period 1 day, a grace time
   of a few hours, your email as the contact). Put them into the `backup` service's variables.
2. In the backup bucket's settings add a lifecycle rule that deletes objects under `dumps/` after 30
   days. The job never deletes anything from the backup bucket.
3. Also turn on Railway's own scheduled volume backups for the `Postgres` service, if your plan has
   them. They are a second, independent copy and are quick to restore.

### Protecting the backup
R2 tokens cannot forbid deleting, so anyone holding the backup token can delete the backup, and the
`backup` service holds it. Keep the backup bucket in a different Cloudflare account from the live
one and, where your plan offers them, turn on bucket lock rules (a retention period) for it.

### Restoring
Practise this once before you need it. Use a copy of the database, not the live one.

- **Database.** The restore script lives in the backup image. Railway's private network is not
  reachable from your computer, so turn on the `Postgres` service's public TCP proxy for the
  duration and use its public URL:
  ```sh
  docker build -t shiply-backup backup
  docker run -it --rm -e BACKUP_S3_ENDPOINT=... -e BACKUP_S3_BUCKET=... \
    -e BACKUP_S3_ACCESS_KEY_ID=... -e BACKUP_S3_SECRET_ACCESS_KEY=... \
    shiply-backup restore.sh                     # lists the dumps
  docker run -it --rm <the same four, plus> -e DATABASE_MIGRATION_URL=<public URL> \
    shiply-backup restore.sh <dump name>         # restores it
  ```
  Stop the `backend` service first, and start it again afterwards. Everything written after the dump
  is lost. Turn the TCP proxy off again.
- **Files.** `rclone copy backup:<backup bucket>/files live:<live bucket>`, with the two remotes set
  up as in `backup/backup.sh`.

Keep a copy of the Railway and Vercel variables somewhere safe: without them the passwords and
secrets are gone.

## Known limits
- The backend's runtime has `DATABASE_MIGRATION_URL` (the database owner) in its environment, because
  Railway gives a service's variables to its pre-deploy step and to the running app alike. If someone
  could run code inside the backend, they could use it to bypass row-level security. The app does not
  read it, and moving migrations to a separate service would remove the exposure.
- One backend instance and one database: a deploy or a database restart is a short outage.
- Backups run once a day: up to a day of changes is lost if the database is lost.
- Unfinished uploads are not cleaned up, and a failed email is logged but not retried.
- The audit log is written after the change it records, not in the same transaction.
- `pnpm audit` reports three moderate issues inside Sequelize and Umzug dependencies (`uuid`, `glob`,
  `semver`). None of the affected functions is used here; re-check when they are updated.
