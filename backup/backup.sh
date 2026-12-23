#!/bin/sh
# Backs up the database and the uploaded files to a second bucket, then exits. Meant to run as a
# scheduled Railway job (see docs/DEPLOYMENT.md). Settings come from the environment:
#
#   DATABASE_MIGRATION_URL   the owner role: the app role cannot see rows past row-level security
#   S3_ENDPOINT, S3_BUCKET, S3_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY   the live files bucket
#   BACKUP_S3_ENDPOINT, BACKUP_S3_BUCKET, BACKUP_S3_ACCESS_KEY_ID, BACKUP_S3_SECRET_ACCESS_KEY
#   HEALTHCHECK_DATABASE_URL, HEALTHCHECK_FILES_URL   monitor URLs (optional but recommended)
#   BACKUP_S3_PROVIDER       defaults to Cloudflare
#
# The two backups are independent: one failing does not skip the other, and the job exits non-zero
# if either failed. Each reports to its own monitor, which also notices a job that never ran.
set -u

need() {
  eval "value=\${$1:-}"
  if [ -z "$value" ]; then
    echo "$1 is not set" >&2
    exit 1
  fi
}
for name in DATABASE_MIGRATION_URL S3_ENDPOINT S3_BUCKET S3_ACCESS_KEY_ID S3_SECRET_ACCESS_KEY \
  BACKUP_S3_ENDPOINT BACKUP_S3_BUCKET BACKUP_S3_ACCESS_KEY_ID BACKUP_S3_SECRET_ACCESS_KEY; do
  need "$name"
done

# rclone reads its remotes from the environment: `live` is the production bucket, `backup` the second.
export RCLONE_CONFIG=/dev/null
export RCLONE_CONFIG_LIVE_TYPE=s3 RCLONE_CONFIG_LIVE_PROVIDER=Cloudflare
export RCLONE_CONFIG_LIVE_ENDPOINT="$S3_ENDPOINT"
export RCLONE_CONFIG_LIVE_ACCESS_KEY_ID="$S3_ACCESS_KEY_ID"
export RCLONE_CONFIG_LIVE_SECRET_ACCESS_KEY="$S3_SECRET_ACCESS_KEY"
export RCLONE_CONFIG_BACKUP_TYPE=s3 RCLONE_CONFIG_BACKUP_PROVIDER="${BACKUP_S3_PROVIDER:-Cloudflare}"
export RCLONE_CONFIG_BACKUP_ENDPOINT="$BACKUP_S3_ENDPOINT"
export RCLONE_CONFIG_BACKUP_ACCESS_KEY_ID="$BACKUP_S3_ACCESS_KEY_ID"
export RCLONE_CONFIG_BACKUP_SECRET_ACCESS_KEY="$BACKUP_S3_SECRET_ACCESS_KEY"
# The tokens may not create buckets, and the buckets already exist.
export RCLONE_CONFIG_LIVE_NO_CHECK_BUCKET=true RCLONE_CONFIG_BACKUP_NO_CHECK_BUCKET=true

database() {
  name="shiply-$(date -u +%Y%m%dT%H%M%SZ).dump"
  file="/tmp/$name"
  trap 'rm -f "$file"' EXIT
  pg_dump --format=custom --file="$file" "$DATABASE_MIGRATION_URL"
  # A dump that cannot be read back is not a backup.
  pg_restore --list "$file" > /dev/null
  rclone rcat "backup:$BACKUP_S3_BUCKET/dumps/$name" < "$file"
  remote_size="$(rclone lsf --format s "backup:$BACKUP_S3_BUCKET/dumps/$name" | tr -d '\r\n')"
  if [ "$remote_size" != "$(wc -c < "$file" | tr -d ' ')" ]; then
    echo "the uploaded copy of $name has the wrong size" >&2
    exit 1
  fi
  echo "database backup $name: $remote_size bytes"
}

# `copy` only adds and updates, so a file deleted from the live bucket stays in the backup.
files() {
  rclone copy "live:$S3_BUCKET" "backup:$BACKUP_S3_BUCKET/files" --transfers 4 --stats-one-line -v
}

# Tells a monitoring service (Healthchecks.io or similar) how a run went; it emails when a ping is
# late or missing. $1 = monitor URL (may be empty), $2 = exit code.
report() {
  [ -n "$1" ] || return 0
  suffix=''
  [ "$2" -eq 0 ] || suffix='/fail'
  curl -fsS -m 10 --retry 3 -o /dev/null "$1$suffix" || echo "could not reach the monitor" >&2
}

# A subshell with `set -e`: the first failing command ends that backup only.
( set -e; database ); db=$?
report "${HEALTHCHECK_DATABASE_URL:-}" "$db"
( set -e; files ); fl=$?
report "${HEALTHCHECK_FILES_URL:-}" "$fl"

[ "$db" -eq 0 ] || echo "database backup FAILED" >&2
[ "$fl" -eq 0 ] || echo "files backup FAILED" >&2
[ "$db" -eq 0 ] && [ "$fl" -eq 0 ]
