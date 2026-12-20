// Tickets get their own staff chat. Messages and read marks now belong to a shipment or a ticket.

const UP = `
  ALTER TABLE shipment_messages RENAME TO chat_messages;
  ALTER POLICY shipment_messages_isolation ON chat_messages RENAME TO chat_messages_isolation;
  ALTER INDEX shipment_messages_shipment_idx RENAME TO chat_messages_shipment_idx;
  ALTER INDEX shipment_messages_tenant_idx RENAME TO chat_messages_tenant_idx;
  ALTER TABLE chat_messages
    ALTER COLUMN shipment_id DROP NOT NULL,
    ADD COLUMN ticket_id uuid,
    ADD FOREIGN KEY (tenant_id, ticket_id) REFERENCES tickets (tenant_id, id),
    ADD CHECK (num_nonnulls(shipment_id, ticket_id) = 1);
  CREATE INDEX chat_messages_ticket_idx ON chat_messages (ticket_id, created_at)
    WHERE ticket_id IS NOT NULL;

  ALTER TABLE shipment_read_state RENAME TO chat_reads;
  ALTER POLICY shipment_read_state_isolation ON chat_reads RENAME TO chat_reads_isolation;
  ALTER INDEX shipment_read_state_tenant_idx RENAME TO chat_reads_tenant_idx;
  ALTER TABLE chat_reads
    DROP CONSTRAINT shipment_read_state_pkey,
    ALTER COLUMN shipment_id DROP NOT NULL,
    ADD COLUMN id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    ADD COLUMN ticket_id uuid,
    ADD FOREIGN KEY (tenant_id, ticket_id) REFERENCES tickets (tenant_id, id),
    ADD CHECK (num_nonnulls(shipment_id, ticket_id) = 1),
    ADD CONSTRAINT chat_reads_shipment_user_key UNIQUE (shipment_id, user_id),
    ADD CONSTRAINT chat_reads_ticket_user_key UNIQUE (ticket_id, user_id);
`;

// Ticket messages have nowhere to go back to, so they are lost.
const DOWN = `
  DELETE FROM chat_reads WHERE ticket_id IS NOT NULL;
  ALTER TABLE chat_reads
    DROP COLUMN ticket_id,
    DROP COLUMN id,
    DROP CONSTRAINT chat_reads_shipment_user_key,
    ALTER COLUMN shipment_id SET NOT NULL,
    ADD CONSTRAINT shipment_read_state_pkey PRIMARY KEY (shipment_id, user_id);
  ALTER INDEX chat_reads_tenant_idx RENAME TO shipment_read_state_tenant_idx;
  ALTER POLICY chat_reads_isolation ON chat_reads RENAME TO shipment_read_state_isolation;
  ALTER TABLE chat_reads RENAME TO shipment_read_state;

  DELETE FROM chat_messages WHERE ticket_id IS NOT NULL;
  ALTER TABLE chat_messages DROP COLUMN ticket_id, ALTER COLUMN shipment_id SET NOT NULL;
  ALTER INDEX chat_messages_shipment_idx RENAME TO shipment_messages_shipment_idx;
  ALTER INDEX chat_messages_tenant_idx RENAME TO shipment_messages_tenant_idx;
  ALTER POLICY chat_messages_isolation ON chat_messages RENAME TO shipment_messages_isolation;
  ALTER TABLE chat_messages RENAME TO shipment_messages;
`;

const run = (sequelize, sql) =>
  sequelize.transaction((transaction) => sequelize.query(sql, { transaction }));

export async function up({ sequelize }) {
  await run(sequelize, UP);
}

export async function down({ sequelize }) {
  await run(sequelize, DOWN);
}
