// Messages brought in from another app keep their original sender's name. The row still records, in
// author_id, who imported it.

export async function up({ sequelize }) {
  await sequelize.query(
    `ALTER TABLE chat_messages
       ADD COLUMN author_name text CHECK (char_length(author_name) BETWEEN 1 AND 120)`,
  );
}

export async function down({ sequelize }) {
  await sequelize.query('ALTER TABLE chat_messages DROP COLUMN author_name');
}
