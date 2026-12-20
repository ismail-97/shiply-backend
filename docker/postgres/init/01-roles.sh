#!/bin/sh
# Runs once, on first container start. Passwords/DB names come from the container environment.
set -eu

psql -v ON_ERROR_STOP=1 \
  --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" \
  -v app_password="$POSTGRES_APP_PASSWORD" \
  -v main_db="$POSTGRES_DB" <<'SQL'
-- Runtime role used by the NestJS app. NOT a superuser and NOT the table owner,
-- so Row-Level Security policies always apply to it.
CREATE ROLE shiply_app LOGIN PASSWORD :'app_password'
  NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
GRANT CONNECT ON DATABASE :"main_db" TO shiply_app;
SQL

# A separate database for tests, so they never touch dev data. Not set in production.
if [ -n "${POSTGRES_TEST_DB:-}" ]; then
  psql -v ON_ERROR_STOP=1 \
    --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" \
    -v test_db="$POSTGRES_TEST_DB" <<'SQL'
CREATE DATABASE :"test_db" OWNER shiply_owner;
GRANT CONNECT ON DATABASE :"test_db" TO shiply_app;
SQL
fi
