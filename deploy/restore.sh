#!/bin/sh
# Replaces the database with a backup: everything written since that dump is lost.
#   ./restore.sh backups/shiply-20260101T000000Z.dump
set -eu
file="$(realpath "${1:?usage: restore.sh <dump file>}")"
cd "$(dirname "$0")"
printf 'Replace the live database with %s? Type "restore": ' "$file"
read -r answer
[ "$answer" = restore ] || exit 1
docker compose --env-file .env stop backend
docker compose --env-file .env exec -T postgres \
  pg_restore -U shiply_owner -d shiply --clean --if-exists --single-transaction < "$file"
docker compose --env-file .env start backend
