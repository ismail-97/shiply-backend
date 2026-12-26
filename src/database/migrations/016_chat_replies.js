// A chat message can answer an earlier one in the same chat. The pair (tenant, id) is the
// foreign key, so a reply can never point at another company's message.

const UP = `
  ALTER TABLE chat_messages
    ADD COLUMN reply_to_id uuid,
    ADD CONSTRAINT chat_messages_reply_fkey
      FOREIGN KEY (tenant_id, reply_to_id) REFERENCES chat_messages (tenant_id, id);
  CREATE INDEX chat_messages_reply_idx ON chat_messages (reply_to_id) WHERE reply_to_id IS NOT NULL;
`;

const DOWN = `
  ALTER TABLE chat_messages DROP COLUMN reply_to_id;
`;

const run = (sequelize, sql) =>
  sequelize.transaction((transaction) => sequelize.query(sql, { transaction }));

export async function up({ sequelize }) {
  await run(sequelize, UP);
}

export async function down({ sequelize }) {
  await run(sequelize, DOWN);
}
