// Costs on tickets, and what each ticket amount is worth in the company's currency.
//
// The rate is the one a person confirmed when saving. Costs are archived, never deleted.

const CURRENCY = `~ '^[A-Z]{3}$'`;

const UP = `
  ALTER TABLE tickets
    ADD COLUMN cost_base_amount       bigint,
    ADD COLUMN paid_share_base_amount bigint,
    ADD COLUMN cost_base_currency     char(3) CHECK (cost_base_currency ${CURRENCY}),
    -- { from, to, rate } as confirmed; NULL when the cost is already in the base currency.
    ADD COLUMN cost_rate              jsonb;

  CREATE TABLE costs (
    id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id     uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    ticket_id     uuid NOT NULL,
    label         text NOT NULL,
    amount        bigint NOT NULL CHECK (amount > 0),
    currency      char(3) NOT NULL CHECK (currency ${CURRENCY}),
    base_amount   bigint NOT NULL CHECK (base_amount >= 0),
    base_currency char(3) NOT NULL CHECK (base_currency ${CURRENCY}),
    rate          jsonb,
    created_by    uuid NOT NULL REFERENCES users(id),
    created_at    timestamptz NOT NULL DEFAULT clock_timestamp(),
    updated_at    timestamptz NOT NULL DEFAULT now(),
    archived_at   timestamptz,
    FOREIGN KEY (tenant_id, ticket_id) REFERENCES tickets (tenant_id, id)
  );
  CREATE INDEX costs_ticket_idx ON costs (ticket_id, created_at);
  CREATE INDEX costs_tenant_idx ON costs (tenant_id);

  ALTER TABLE costs ENABLE ROW LEVEL SECURITY;
  ALTER TABLE costs FORCE  ROW LEVEL SECURITY;
  CREATE POLICY costs_isolation ON costs
    USING      (tenant_id = app_tenant_id())
    WITH CHECK (tenant_id = app_tenant_id());
  GRANT SELECT, INSERT, UPDATE ON costs TO shiply_app;
`;

export async function up({ sequelize }) {
  await sequelize.transaction((transaction) => sequelize.query(UP, { transaction }));
}

export async function down({ sequelize }) {
  await sequelize.query(`
    DROP TABLE IF EXISTS costs;
    ALTER TABLE tickets
      DROP COLUMN IF EXISTS cost_rate,
      DROP COLUMN IF EXISTS cost_base_currency,
      DROP COLUMN IF EXISTS paid_share_base_amount,
      DROP COLUMN IF EXISTS cost_base_amount;
  `);
}
