#!/bin/sh
# Dumps the database to deploy/backups/ and keeps the newest 14. Run it daily from cron.
set -eu
cd "$(dirname "$0")"
mkdir -p backups
umask 077
file="backups/shiply-$(date -u +%Y%m%dT%H%M%SZ).dump"
# Written under another name first, so a failed dump never looks like a backup.
docker compose --env-file .env exec -T postgres \
  pg_dump -U shiply_owner -Fc shiply > "$file.part"
mv "$file.part" "$file"
ls -1t backups/*.dump | tail -n +15 | xargs -r rm --
echo "$file"
