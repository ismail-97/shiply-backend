// Removing a file deletes it, in storage and here, instead of hiding it. Files archived before this
// stay hidden: `archived_at` is kept for them.

export async function up({ sequelize }) {
  await sequelize.query('GRANT DELETE ON attachments TO shiply_app');
}

export async function down({ sequelize }) {
  await sequelize.query('REVOKE DELETE ON attachments FROM shiply_app');
}
