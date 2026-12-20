# Deploying Shiply to one server

Caddy (HTTPS), the frontend, the backend, Postgres and Redis run with Docker Compose. Files live in
Cloudflare R2 and email goes through Loops.

## Before you start
- A Linux server (2 GB of memory or more: the images are built on it) with Docker and its compose
  plugin. Open ports 80 and 443 only.
- A domain whose DNS `A` record points at the server.
- A private R2 bucket and an API token limited to reading and writing that bucket.
- A Loops account with the four transactional emails (see `.env.example`).

### R2 bucket CORS
The browser uploads straight to the bucket, so it needs this rule:

```json
[
  {
    "AllowedOrigins": ["https://shiply.example.com"],
    "AllowedMethods": ["GET", "PUT"],
    "AllowedHeaders": ["content-type"],
    "MaxAgeSeconds": 3600
  }
]
```

## First deployment
```sh
git clone git@github.com:ismail-97/shiply-backend.git backend
git clone git@github.com:ismail-97/shiply-frontend.git frontend
cd backend/deploy
cp env.example .env          # fill it in
chmod 600 .env
docker compose --env-file .env up -d --build
docker compose --env-file .env ps
curl https://shiply.example.com/api/health/ready
```

The database passwords are set when the database is first created; changing `.env` later does not
change them.

## Updating
```sh
cd backend/deploy
./backup.sh
git -C .. pull && git -C ../../frontend pull
docker compose --env-file .env up -d --build
```
Migrations run by themselves before the new backend starts. There is no automatic rollback: to go
back, check out the previous commits and, if a migration ran, restore the backup taken above.

The domain and the storage address are built into the frontend, so changing either needs `--build`.

## Health and logs
- `GET /api/health`: the backend process answers.
- `GET /api/health/ready`: database, Redis and storage are reachable (503 otherwise). Point an uptime
  monitor here: nothing on the server tells you when it is down.
- `docker compose --env-file .env logs -f backend` shows one JSON object per line;
  `... logs -f caddy` shows each request. Docker keeps 50 MB per service.

## Backups
`deploy/backup.sh` writes a dump to `deploy/backups/` and keeps the newest 14. Schedule it daily:

```cron
15 3 * * * /home/deploy/backend/deploy/backup.sh >> /home/deploy/backup.log 2>&1
```

A backup on the same server does not survive losing the server: copy the dumps elsewhere (for
example to a second R2 bucket with `rclone`). Keep a copy of `deploy/.env` somewhere safe too.
Uploaded files are not in the dumps; they stay in R2.

To restore: `./restore.sh backups/<file>.dump`. Practise it once before you need it.

## Known limits
- One server: an update or a reboot is a short outage.
- Unfinished uploads are not cleaned up, and a failed email is logged but not retried.
- The audit log is written after the change it records, not in the same transaction.
- `pnpm audit` reports two moderate issues inside Sequelize's dependencies (`uuid`, `glob`). Neither
  affected function is used here; re-check when Sequelize is updated.
