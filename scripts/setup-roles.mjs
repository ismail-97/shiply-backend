// Usage: node scripts/setup-roles.mjs
//
// Creates the runtime database role `shiply_app` (or resets its password), so a managed Postgres
// needs no hand-run SQL. Local Docker does the same in docker/postgres/init/01-roles.sh.
// Safe to run on every deploy, before the migrations (their GRANTs name this role).
//
// Needs DATABASE_MIGRATION_URL (a role that can create roles) and APP_DB_PASSWORD, the password the
// app's DATABASE_URL uses. The role is not a superuser and does not bypass row-level security.
import { Sequelize, QueryTypes } from 'sequelize';

const url = process.env.DATABASE_MIGRATION_URL;
const password = process.env.APP_DB_PASSWORD;
if (!url || !password) {
  console.error('DATABASE_MIGRATION_URL and APP_DB_PASSWORD are required');
  process.exit(1);
}

const sequelize = new Sequelize(url, { dialect: 'postgres', logging: false });
try {
  // format() quotes the password as a literal, so it cannot break out of the statement.
  const [{ role, grant }] = await sequelize.query(
    `SELECT
       format(
         CASE WHEN EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'shiply_app')
           THEN 'ALTER ROLE shiply_app WITH LOGIN PASSWORD %L NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS'
           ELSE 'CREATE ROLE shiply_app LOGIN PASSWORD %L NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS'
         END,
         :password) AS role,
       format('GRANT CONNECT ON DATABASE %I TO shiply_app', current_database()) AS grant`,
    { replacements: { password }, type: QueryTypes.SELECT },
  );
  await sequelize.query(role);
  await sequelize.query(grant);
  console.log('database role shiply_app is ready');
} finally {
  await sequelize.close();
}
