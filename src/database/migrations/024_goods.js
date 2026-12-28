// Goods bought and resold inside a shipment: a company's list of products, and the lines of them on
// a shipment with what each piece cost and sells for. Their weight, when known, fills the bag like
// any other; it is never charged per kg.

const CURRENCY = `~ '^[A-Z]{3}$'`;

const TABLES = ['products', 'shipment_goods'];

const UP = `
  CREATE TABLE products (
    id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id      uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    name           text NOT NULL,
    -- Usual cost, price and weight of one piece. They only fill in a new line.
    cost_amount    bigint CHECK (cost_amount >= 0),
    cost_currency  char(3) CHECK (cost_currency ${CURRENCY}),
    price_amount   bigint CHECK (price_amount >= 0),
    price_currency char(3) CHECK (price_currency ${CURRENCY}),
    weight_kg      numeric(8,3) CHECK (weight_kg > 0),
    archived_at    timestamptz,
    created_at     timestamptz NOT NULL DEFAULT now(),
    updated_at     timestamptz NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, id),
    CHECK ((cost_amount IS NULL) = (cost_currency IS NULL)),
    CHECK ((price_amount IS NULL) = (price_currency IS NULL))
  );
  CREATE UNIQUE INDEX products_name_key
    ON products (tenant_id, lower(name)) WHERE archived_at IS NULL;
  CREATE INDEX products_tenant_name_idx ON products (tenant_id, name);
  CREATE INDEX products_tenant_archived_idx ON products (tenant_id, archived_at);

  -- What the goods are sold in, and with them the whole shipment. NULL without goods.
  ALTER TABLE shipments ADD COLUMN goods_currency char(3) CHECK (goods_currency ${CURRENCY});

  CREATE TABLE shipment_goods (
    id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id          uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    shipment_id        uuid NOT NULL,
    product_id         uuid NOT NULL,
    quantity           integer NOT NULL CHECK (quantity BETWEEN 1 AND 100000),
    -- Weight of the whole line, not of one piece.
    weight_kg          numeric(8,2) CHECK (weight_kg > 0),
    -- One piece, in the shipment's goods_currency.
    price_amount       bigint NOT NULL CHECK (price_amount >= 0),
    -- One piece, as it was bought. NULL until an owner or admin fills it in.
    cost_amount        bigint CHECK (cost_amount >= 0),
    cost_currency      char(3) CHECK (cost_currency ${CURRENCY}),
    -- The rate as confirmed: { from, to, rate }. NULL when no conversion was needed.
    cost_rate          jsonb,
    -- The whole line in the company's currency at the time.
    cost_base_amount   bigint CHECK (cost_base_amount >= 0),
    cost_base_currency char(3) CHECK (cost_base_currency ${CURRENCY}),
    position           integer NOT NULL,
    FOREIGN KEY (tenant_id, shipment_id) REFERENCES shipments (tenant_id, id) ON DELETE CASCADE,
    FOREIGN KEY (tenant_id, product_id) REFERENCES products (tenant_id, id),
    CHECK (num_nulls(cost_amount, cost_currency, cost_base_amount, cost_base_currency) IN (0, 4))
  );
  CREATE INDEX shipment_goods_shipment_idx ON shipment_goods (shipment_id);
  CREATE INDEX shipment_goods_product_idx ON shipment_goods (product_id);
  CREATE INDEX shipment_goods_tenant_idx ON shipment_goods (tenant_id);

  ALTER TABLE invoice_lines DROP CONSTRAINT invoice_lines_kind_check;
  ALTER TABLE invoice_lines ADD CONSTRAINT invoice_lines_kind_check
    CHECK (kind IN ('item', 'goods', 'adjustment'));
`;

export async function up({ sequelize }) {
  await sequelize.transaction(async (transaction) => {
    const run = (sql) => sequelize.query(sql, { transaction });
    await run(UP);
    for (const t of TABLES) {
      await run(`
        ALTER TABLE ${t} ENABLE ROW LEVEL SECURITY;
        ALTER TABLE ${t} FORCE  ROW LEVEL SECURITY;
        CREATE POLICY ${t}_isolation ON ${t}
          USING      (tenant_id = app_tenant_id())
          WITH CHECK (tenant_id = app_tenant_id());
        GRANT SELECT, INSERT, UPDATE, DELETE ON ${t} TO shiply_app;
      `);
    }
  });
}

// Fails, on purpose, once goods are on an invoice: undoing it would falsify that invoice.
export async function down({ sequelize }) {
  await sequelize.transaction((transaction) =>
    sequelize.query(
      `
      ALTER TABLE invoice_lines DROP CONSTRAINT invoice_lines_kind_check;
      ALTER TABLE invoice_lines ADD CONSTRAINT invoice_lines_kind_check
        CHECK (kind IN ('item', 'adjustment'));
      DROP TABLE IF EXISTS shipment_goods, products;
      ALTER TABLE shipments DROP COLUMN IF EXISTS goods_currency;
    `,
      { transaction },
    ),
  );
}
