// Every file of a ticket belongs to one of its flights. Files added before this go to the ticket's
// first flight; people move them from there.

const UP = `
  ALTER TABLE ticket_legs ADD CONSTRAINT ticket_legs_ticket_leg_key UNIQUE (tenant_id, ticket_id, id);
  ALTER TABLE attachments ADD COLUMN ticket_leg_id uuid;

  -- Without FORCE the owner reads every company's rows, even where it is not a superuser.
  ALTER TABLE attachments NO FORCE ROW LEVEL SECURITY;
  ALTER TABLE ticket_legs NO FORCE ROW LEVEL SECURITY;
  ALTER TABLE flights     NO FORCE ROW LEVEL SECURITY;
  UPDATE attachments a
     SET ticket_leg_id = (
       SELECT l.id
         FROM ticket_legs l
         JOIN flights f ON f.id = l.flight_id
        WHERE l.ticket_id = a.ticket_id
        ORDER BY f.departs_at_local, l.id
        LIMIT 1)
   WHERE a.ticket_id IS NOT NULL;
  ALTER TABLE attachments FORCE ROW LEVEL SECURITY;
  ALTER TABLE ticket_legs FORCE ROW LEVEL SECURITY;
  ALTER TABLE flights     FORCE ROW LEVEL SECURITY;

  -- The flight has to be one of the same ticket.
  ALTER TABLE attachments
    ADD CONSTRAINT attachments_ticket_leg_fkey FOREIGN KEY (tenant_id, ticket_id, ticket_leg_id)
      REFERENCES ticket_legs (tenant_id, ticket_id, id),
    ADD CONSTRAINT attachments_ticket_leg_check
      CHECK ((ticket_id IS NULL) = (ticket_leg_id IS NULL));
  CREATE INDEX attachments_ticket_leg_idx ON attachments (ticket_leg_id, created_at)
    WHERE ticket_leg_id IS NOT NULL;
`;

const run = (sequelize, sql) =>
  sequelize.transaction((transaction) => sequelize.query(sql, { transaction }));

export async function up({ sequelize }) {
  await run(sequelize, UP);
}

export async function down({ sequelize }) {
  await run(
    sequelize,
    `ALTER TABLE attachments DROP COLUMN IF EXISTS ticket_leg_id;
     ALTER TABLE ticket_legs DROP CONSTRAINT IF EXISTS ticket_legs_ticket_leg_key;`,
  );
}
