// Files brought in from a WhatsApp export remember who sent them and when, as the chat names
// them. Both stay empty for files uploaded in the app.

const UP = `
  ALTER TABLE attachments
    ADD COLUMN sent_by text CHECK (char_length(sent_by) <= 120),
    ADD COLUMN sent_at timestamptz;
`;

const DOWN = `
  ALTER TABLE attachments DROP COLUMN sent_by, DROP COLUMN sent_at;
`;

const run = (sequelize, sql) =>
  sequelize.transaction((transaction) => sequelize.query(sql, { transaction }));

export async function up({ sequelize }) {
  await run(sequelize, UP);
}

export async function down({ sequelize }) {
  await run(sequelize, DOWN);
}
