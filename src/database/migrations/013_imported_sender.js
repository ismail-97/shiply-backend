// An imported message's sender may be matched to a team member. author_id is then that person;
// otherwise it stays whoever imported the chat, and only author_name says who wrote it.

export async function up({ sequelize }) {
  await sequelize.query(
    'ALTER TABLE chat_messages ADD COLUMN author_mapped boolean NOT NULL DEFAULT false',
  );
}

export async function down({ sequelize }) {
  await sequelize.query('ALTER TABLE chat_messages DROP COLUMN author_mapped');
}
