// Orders: stock sold to customers, their payments, refunds and returns.
//
// An order needs no invoice: its lines keep the agreed prices and cannot change once it is paid. So a
// payment belongs either to a shipment and its invoice, or to an order.

const CURRENCY = `~ '^[A-Z]{3}$'`;

const tenantId = 'tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE';

// Lines are replaced while an order is unpaid; the rest is only ever archived.
const TABLES = {
  orders: 'INSERT, UPDATE',
  order_lines: 'INSERT, DELETE',
  order_returns: 'INSERT, UPDATE',
};

const UP = `
  CREATE TABLE orders (
    id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    ${tenantId},
    number      integer NOT NULL CHECK (number > 0),
    customer_id uuid NOT NULL,
    currency    char(3) NOT NULL CHECK (currency ${CURRENCY}),
    -- Derived from its lines, returns and payments. Cancelled is an order with nothing left in it.
    status      text NOT NULL DEFAULT 'unpaid'
                CHECK (status IN ('unpaid', 'partial', 'paid', 'cancelled')),
    note        text,
    created_by  uuid NOT NULL REFERENCES users(id),
    created_at  timestamptz NOT NULL DEFAULT now(),
    updated_at  timestamptz NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, id),
    UNIQUE (tenant_id, number),
    FOREIGN KEY (tenant_id, customer_id) REFERENCES customers (tenant_id, id)
  );
  CREATE INDEX orders_tenant_created_idx ON orders (tenant_id, created_at);
  CREATE INDEX orders_customer_idx ON orders (customer_id);

  CREATE TABLE order_lines (
    id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    ${tenantId},
    order_id     uuid NOT NULL,
    -- One line takes from one lot, so every sale is known by the ticket its goods came on.
    stock_lot_id uuid NOT NULL,
    quantity     numeric(9,3) NOT NULL CHECK (quantity > 0 AND quantity <= 100000),
    -- One piece or kg, in the order's currency.
    price_amount bigint NOT NULL CHECK (price_amount > 0),
    position     integer NOT NULL,
    UNIQUE (tenant_id, id),
    FOREIGN KEY (tenant_id, order_id) REFERENCES orders (tenant_id, id),
    FOREIGN KEY (tenant_id, stock_lot_id) REFERENCES stock_lots (tenant_id, id)
  );
  CREATE INDEX order_lines_order_idx ON order_lines (order_id);
  CREATE INDEX order_lines_lot_idx ON order_lines (stock_lot_id);
  CREATE INDEX order_lines_tenant_idx ON order_lines (tenant_id);

  ALTER TABLE stock_losses ADD UNIQUE (tenant_id, id);

  CREATE TABLE order_returns (
    id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    ${tenantId},
    order_line_id uuid NOT NULL,
    quantity      numeric(9,3) NOT NULL CHECK (quantity > 0),
    -- Set when the goods could not be sold again. NULL when they went back to the stock.
    stock_loss_id uuid,
    note          text,
    created_by    uuid NOT NULL REFERENCES users(id),
    archived_at   timestamptz,
    created_at    timestamptz NOT NULL DEFAULT clock_timestamp(),
    FOREIGN KEY (tenant_id, order_line_id) REFERENCES order_lines (tenant_id, id),
    FOREIGN KEY (tenant_id, stock_loss_id) REFERENCES stock_losses (tenant_id, id)
  );
  CREATE INDEX order_returns_line_idx ON order_returns (order_line_id);
  CREATE INDEX order_returns_loss_idx ON order_returns (stock_loss_id);
  CREATE INDEX order_returns_tenant_idx ON order_returns (tenant_id);

  -- "invoice_amount" of an order's payment is what it settles in the order's currency.
  ALTER TABLE payments
    ALTER COLUMN shipment_id DROP NOT NULL,
    ALTER COLUMN invoice_id DROP NOT NULL,
    ADD COLUMN order_id uuid,
    ADD COLUMN kind text NOT NULL DEFAULT 'payment' CHECK (kind IN ('payment', 'refund')),
    ADD CONSTRAINT payments_order_fkey
      FOREIGN KEY (tenant_id, order_id) REFERENCES orders (tenant_id, id),
    ADD CONSTRAINT payments_target_check CHECK (
      num_nonnulls(shipment_id, order_id) = 1
      AND (shipment_id IS NULL) = (invoice_id IS NULL)
      AND (kind = 'payment' OR order_id IS NOT NULL)
    );
  CREATE INDEX payments_order_idx ON payments (order_id, created_at);
`;

export async function up({ sequelize }) {
  await sequelize.transaction(async (transaction) => {
    const run = (sql) => sequelize.query(sql, { transaction });
    await run(UP);
    for (const [t, writes] of Object.entries(TABLES)) {
      await run(`
        ALTER TABLE ${t} ENABLE ROW LEVEL SECURITY;
        ALTER TABLE ${t} FORCE  ROW LEVEL SECURITY;
        CREATE POLICY ${t}_isolation ON ${t}
          USING      (tenant_id = app_tenant_id())
          WITH CHECK (tenant_id = app_tenant_id());
        GRANT SELECT, ${writes} ON ${t} TO shiply_app;
      `);
    }
  });
}

// Fails, on purpose, once an order was paid: that would throw away money records.
export async function down({ sequelize }) {
  await sequelize.transaction((transaction) =>
    sequelize.query(
      `
      DO $$ BEGIN
        IF EXISTS (SELECT FROM payments WHERE order_id IS NOT NULL)
        THEN RAISE EXCEPTION 'Orders have payments; this cannot be undone';
        END IF;
      END $$;
      ALTER TABLE payments
        DROP CONSTRAINT payments_target_check,
        DROP COLUMN order_id,
        DROP COLUMN kind,
        ALTER COLUMN shipment_id SET NOT NULL,
        ALTER COLUMN invoice_id SET NOT NULL;
      DROP TABLE IF EXISTS order_returns, order_lines, orders;
      ALTER TABLE stock_losses DROP CONSTRAINT stock_losses_tenant_id_id_key;
    `,
      { transaction },
    ),
  );
}
