// Images, videos and documents sent in the team chat. They are kept apart from a record's
// attachments, so they can never be shared with the customer.

const UP = `
  ALTER TABLE chat_messages
    ADD CONSTRAINT chat_messages_tenant_id_key UNIQUE (tenant_id, id),
    -- A message with files may have no text.
    DROP CONSTRAINT shipment_messages_body_check,
    ADD CONSTRAINT chat_messages_body_check CHECK (char_length(body) <= 4000);

  CREATE TABLE chat_files (
    id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id    uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    shipment_id  uuid,
    ticket_id    uuid,
    -- NULL until the message is sent; such rows are never shown.
    message_id   uuid,
    file_name    text NOT NULL,
    content_type text NOT NULL,
    size         integer NOT NULL CHECK (size > 0),
    storage_key  text NOT NULL UNIQUE,
    created_by   uuid NOT NULL REFERENCES users(id),
    created_at   timestamptz NOT NULL DEFAULT clock_timestamp(),
    FOREIGN KEY (tenant_id, shipment_id) REFERENCES shipments (tenant_id, id),
    FOREIGN KEY (tenant_id, ticket_id) REFERENCES tickets (tenant_id, id),
    FOREIGN KEY (tenant_id, message_id) REFERENCES chat_messages (tenant_id, id),
    CHECK (num_nonnulls(shipment_id, ticket_id) = 1)
  );
  CREATE INDEX chat_files_message_idx ON chat_files (message_id, created_at);
  CREATE INDEX chat_files_shipment_idx ON chat_files (shipment_id) WHERE shipment_id IS NOT NULL;
  CREATE INDEX chat_files_ticket_idx ON chat_files (ticket_id) WHERE ticket_id IS NOT NULL;
  CREATE INDEX chat_files_tenant_idx ON chat_files (tenant_id);

  ALTER TABLE chat_files ENABLE ROW LEVEL SECURITY;
  ALTER TABLE chat_files FORCE  ROW LEVEL SECURITY;
  CREATE POLICY chat_files_isolation ON chat_files
    USING      (tenant_id = app_tenant_id())
    WITH CHECK (tenant_id = app_tenant_id());
  GRANT SELECT, INSERT, UPDATE ON chat_files TO shiply_app;
`;

// Messages that only carried files have no text to fall back on, so they keep a placeholder.
const DOWN = `
  DROP TABLE chat_files;
  UPDATE chat_messages SET body = '(file)' WHERE body = '';
  ALTER TABLE chat_messages
    DROP CONSTRAINT chat_messages_tenant_id_key,
    DROP CONSTRAINT chat_messages_body_check,
    ADD CONSTRAINT shipment_messages_body_check CHECK (char_length(body) BETWEEN 1 AND 4000);
`;

const run = (sequelize, sql) =>
  sequelize.transaction((transaction) => sequelize.query(sql, { transaction }));

export async function up({ sequelize }) {
  await run(sequelize, UP);
}

export async function down({ sequelize }) {
  await run(sequelize, DOWN);
}
