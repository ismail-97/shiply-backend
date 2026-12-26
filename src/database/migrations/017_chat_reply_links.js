// Chat history stays append-only for the app role. The one thing an owner may change later is
// which message an imported one answers, so only that column gets UPDATE.

const UP = `
  GRANT UPDATE (reply_to_id) ON chat_messages TO shiply_app;
`;

const DOWN = `
  REVOKE UPDATE (reply_to_id) ON chat_messages FROM shiply_app;
`;

const run = (sequelize, sql) =>
  sequelize.transaction((transaction) => sequelize.query(sql, { transaction }));

export async function up({ sequelize }) {
  await run(sequelize, UP);
}

export async function down({ sequelize }) {
  await run(sequelize, DOWN);
}
