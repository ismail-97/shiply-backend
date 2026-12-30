// The customer pays a shipment's costs on top of its price, so each one is kept in that currency too.

const UP = `
  ALTER TABLE costs
    ADD COLUMN charge_amount bigint CHECK (charge_amount >= 0),
    ADD COLUMN charge_currency char(3),
    ADD CONSTRAINT costs_charge_check CHECK (
      num_nonnulls(charge_amount, charge_currency) IN (0, 2)
      AND (charge_amount IS NULL OR shipment_id IS NOT NULL)
    );
`;

const DOWN = `
  ALTER TABLE costs DROP COLUMN charge_amount, DROP COLUMN charge_currency;
`;

const run = (sequelize, sql) =>
  sequelize.transaction((transaction) => sequelize.query(sql, { transaction }));

export async function up({ sequelize }) {
  await run(sequelize, UP);
}

export async function down({ sequelize }) {
  await run(sequelize, DOWN);
}
