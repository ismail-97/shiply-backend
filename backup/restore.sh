#!/bin/sh
# Replaces the database with a backup: everything written since that dump is lost.
#
# Run it from this image, where the right Postgres tools are installed (docs/DEPLOYMENT.md):
#   restore.sh                 lists the dumps in the backup bucket
#   restore.sh <dump name>     downloads that dump and restores it over DATABASE_MIGRATION_URL
#
# Needs DATABASE_MIGRATION_URL and the BACKUP_S3_* settings. Stop the backend service first.
set -eu

for name in BACKUP_S3_ENDPOINT BACKUP_S3_BUCKET BACKUP_S3_ACCESS_KEY_ID BACKUP_S3_SECRET_ACCESS_KEY; do
  eval "value=\${$name:-}"
  [ -n "$value" ] || { echo "$name is not set" >&2; exit 1; }
done
export RCLONE_CONFIG=/dev/null RCLONE_CONFIG_BACKUP_TYPE=s3
export RCLONE_CONFIG_BACKUP_PROVIDER="${BACKUP_S3_PROVIDER:-Cloudflare}"
export RCLONE_CONFIG_BACKUP_ENDPOINT="$BACKUP_S3_ENDPOINT"
export RCLONE_CONFIG_BACKUP_ACCESS_KEY_ID="$BACKUP_S3_ACCESS_KEY_ID"
export RCLONE_CONFIG_BACKUP_SECRET_ACCESS_KEY="$BACKUP_S3_SECRET_ACCESS_KEY"
export RCLONE_CONFIG_BACKUP_NO_CHECK_BUCKET=true

if [ $# -eq 0 ]; then
  rclone lsf --format sp "backup:$BACKUP_S3_BUCKET/dumps"
  exit 0
fi

: "${DATABASE_MIGRATION_URL:?DATABASE_MIGRATION_URL is not set}"
name="$1"
file="/tmp/restore.dump"
trap 'rm -f "$file"' EXIT
rclone copyto "backup:$BACKUP_S3_BUCKET/dumps/$name" "$file"
pg_restore --list "$file" > /dev/null

printf 'Replace the live database with %s? Type "restore": ' "$name"
read -r answer
[ "$answer" = restore ] || exit 1
# --no-owner: the dump's owner role is the one that took it, which may not exist on this server.
pg_restore --dbname="$DATABASE_MIGRATION_URL" --clean --if-exists --no-owner --single-transaction "$file"
echo "restored $name"
