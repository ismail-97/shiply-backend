// A picture of goods can say how many pieces it shows. Empty when nobody counted.

const UP = `
  ALTER TABLE attachments
    ADD COLUMN pieces integer CHECK (pieces BETWEEN 1 AND 9999);
`;

const DOWN = `
  ALTER TABLE attachments DROP COLUMN pieces;
`;

const run = (sequelize, sql) =>
  sequelize.transaction((transaction) => sequelize.query(sql, { transaction }));

export async function up({ sequelize }) {
  await run(sequelize, UP);
}

export async function down({ sequelize }) {
  await run(sequelize, DOWN);
}
