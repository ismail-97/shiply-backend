// A person's own picture. It belongs to the account, so it is the same in every company.

export async function up({ sequelize }) {
  await sequelize.query('ALTER TABLE users ADD COLUMN avatar_key text UNIQUE');
}

export async function down({ sequelize }) {
  await sequelize.query('ALTER TABLE users DROP COLUMN avatar_key');
}
