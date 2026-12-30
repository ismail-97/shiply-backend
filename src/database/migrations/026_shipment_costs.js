// A cost belongs to a ticket, as before, or to one shipment.

const UP = `
  ALTER TABLE costs
    ALTER COLUMN ticket_id DROP NOT NULL,
    ADD COLUMN shipment_id uuid,
    ADD CONSTRAINT costs_shipment_fkey
      FOREIGN KEY (tenant_id, shipment_id) REFERENCES shipments (tenant_id, id),
    ADD CONSTRAINT costs_target_check CHECK (num_nonnulls(ticket_id, shipment_id) = 1);
  CREATE INDEX costs_shipment_idx ON costs (shipment_id, created_at)
    WHERE shipment_id IS NOT NULL;
`;

// Shipment costs have no place in the old table.
const DOWN = `
  ALTER TABLE costs NO FORCE ROW LEVEL SECURITY;
  DELETE FROM costs WHERE shipment_id IS NOT NULL;
  ALTER TABLE costs FORCE ROW LEVEL SECURITY;
  ALTER TABLE costs DROP COLUMN shipment_id;
  ALTER TABLE costs ALTER COLUMN ticket_id SET NOT NULL;
`;

const run = (sequelize, sql) =>
  sequelize.transaction((transaction) => sequelize.query(sql, { transaction }));

export async function up({ sequelize }) {
  await run(sequelize, UP);
}

export async function down({ sequelize }) {
  await run(sequelize, DOWN);
}
