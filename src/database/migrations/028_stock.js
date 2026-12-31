// Goods bought before anyone ordered them: lots of stock, on a ticket or from before the system was
// used, and what was lost of them. Goods may now be counted in kg as well as in pieces.

const CURRENCY = `~ '^[A-Z]{3}$'`;
const UNIT = `CHECK (unit IN ('kg', 'unit'))`;

const TABLES = ['stock_lots', 'stock_losses'];

const UP = `
  ALTER TABLE products ADD COLUMN unit text NOT NULL DEFAULT 'unit' ${UNIT};

  -- Copied from the product, so changing it there never changes an old line.
  ALTER TABLE shipment_goods
    ADD COLUMN unit text NOT NULL DEFAULT 'unit' ${UNIT},
    DROP CONSTRAINT shipment_goods_quantity_check,
    ALTER COLUMN quantity TYPE numeric(9,3),
    ADD CONSTRAINT shipment_goods_quantity_check CHECK (
      quantity > 0 AND quantity <= 100000 AND (unit = 'kg' OR quantity = trunc(quantity))
    );
  ALTER TABLE invoice_lines ALTER COLUMN quantity TYPE numeric(9,3);

  CREATE TABLE stock_lots (
    id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id          uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    product_id         uuid NOT NULL,
    -- NULL for stock that came without a ticket in the system.
    ticket_leg_id      uuid,
    unit               text NOT NULL ${UNIT},
    -- As bought. What is left is this minus the losses.
    quantity           numeric(9,3) NOT NULL CHECK (quantity > 0 AND quantity <= 100000),
    weight_kg          numeric(8,2) CHECK (weight_kg > 0),
    -- One piece or kg. The price is only a suggestion for whoever sells it.
    price_amount       bigint CHECK (price_amount >= 0),
    price_currency     char(3) CHECK (price_currency ${CURRENCY}),
    cost_amount        bigint NOT NULL CHECK (cost_amount >= 0),
    cost_currency      char(3) NOT NULL CHECK (cost_currency ${CURRENCY}),
    -- The rate as confirmed: { from, to, rate }. NULL when no conversion was needed.
    cost_rate          jsonb,
    -- The whole lot in the company's currency at the time.
    cost_base_amount   bigint NOT NULL CHECK (cost_base_amount >= 0),
    cost_base_currency char(3) NOT NULL CHECK (cost_base_currency ${CURRENCY}),
    -- NULL while it is on the way.
    arrived_at         timestamptz,
    created_by         uuid NOT NULL REFERENCES users(id),
    archived_at        timestamptz,
    created_at         timestamptz NOT NULL DEFAULT now(),
    updated_at         timestamptz NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, id),
    FOREIGN KEY (tenant_id, product_id) REFERENCES products (tenant_id, id),
    FOREIGN KEY (tenant_id, ticket_leg_id) REFERENCES ticket_legs (tenant_id, id),
    CHECK (unit = 'kg' OR quantity = trunc(quantity)),
    CHECK ((price_amount IS NULL) = (price_currency IS NULL)),
    CHECK (ticket_leg_id IS NOT NULL OR arrived_at IS NOT NULL OR archived_at IS NOT NULL)
  );
  CREATE INDEX stock_lots_tenant_created_idx ON stock_lots (tenant_id, created_at);
  CREATE INDEX stock_lots_product_idx ON stock_lots (product_id);
  CREATE INDEX stock_lots_leg_idx ON stock_lots (ticket_leg_id);

  CREATE TABLE stock_losses (
    id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id    uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    stock_lot_id uuid NOT NULL,
    quantity     numeric(9,3) NOT NULL CHECK (quantity > 0),
    reason       text NOT NULL CHECK (reason IN ('expired', 'damaged', 'missing')),
    note         text,
    created_by   uuid NOT NULL REFERENCES users(id),
    archived_at  timestamptz,
    created_at   timestamptz NOT NULL DEFAULT now(),
    FOREIGN KEY (tenant_id, stock_lot_id) REFERENCES stock_lots (tenant_id, id)
  );
  CREATE INDEX stock_losses_lot_idx ON stock_losses (stock_lot_id);
  CREATE INDEX stock_losses_tenant_idx ON stock_losses (tenant_id);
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

// Fails, on purpose, once something is counted in kg: a rounded quantity would falsify it.
export async function down({ sequelize }) {
  await sequelize.transaction((transaction) =>
    sequelize.query(
      `
      DO $$ BEGIN
        IF EXISTS (SELECT FROM shipment_goods WHERE unit = 'kg')
          OR EXISTS (SELECT FROM invoice_lines WHERE quantity <> trunc(quantity))
        THEN RAISE EXCEPTION 'Goods are counted in kg; this cannot be undone';
        END IF;
      END $$;
      DROP TABLE IF EXISTS stock_losses, stock_lots;
      ALTER TABLE invoice_lines ALTER COLUMN quantity TYPE integer;
      ALTER TABLE shipment_goods
        DROP CONSTRAINT shipment_goods_quantity_check,
        DROP COLUMN unit,
        ALTER COLUMN quantity TYPE integer,
        ADD CONSTRAINT shipment_goods_quantity_check CHECK (quantity BETWEEN 1 AND 100000);
      ALTER TABLE products DROP COLUMN unit;
    `,
      { transaction },
    ),
  );
}
