// The team members working on each shipment. An editor reaches only the shipments they are on;
// owners and admins reach all of them.
//
// Tied to the membership, so removing someone from the team also takes them off their shipments.

const UP = `
  CREATE TABLE shipment_assignees (
    tenant_id   uuid NOT NULL,
    shipment_id uuid NOT NULL,
    user_id     uuid NOT NULL,
    created_at  timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (tenant_id, shipment_id, user_id),
    FOREIGN KEY (tenant_id, shipment_id) REFERENCES shipments (tenant_id, id) ON DELETE CASCADE,
    FOREIGN KEY (user_id, tenant_id) REFERENCES memberships (user_id, tenant_id) ON DELETE CASCADE
  );
  -- "Which shipments is this person on", asked by every editor request.
  CREATE INDEX shipment_assignees_user_idx ON shipment_assignees (user_id, tenant_id, shipment_id);

  -- Existing shipments go to whoever created them, or editors would lose sight of all of them.
  -- Without FORCE the owner reads every company's rows, even where it is not a superuser.
  ALTER TABLE shipments   NO FORCE ROW LEVEL SECURITY;
  ALTER TABLE memberships NO FORCE ROW LEVEL SECURITY;
  INSERT INTO shipment_assignees (tenant_id, shipment_id, user_id)
  SELECT s.tenant_id, s.id, s.created_by
    FROM shipments s
    JOIN memberships m ON m.tenant_id = s.tenant_id AND m.user_id = s.created_by
   WHERE m.role <> 'customer' AND m.status = 'active';
  ALTER TABLE shipments   FORCE ROW LEVEL SECURITY;
  ALTER TABLE memberships FORCE ROW LEVEL SECURITY;

  ALTER TABLE shipment_assignees ENABLE ROW LEVEL SECURITY;
  ALTER TABLE shipment_assignees FORCE  ROW LEVEL SECURITY;
  CREATE POLICY shipment_assignees_isolation ON shipment_assignees
    USING      (tenant_id = app_tenant_id())
    WITH CHECK (tenant_id = app_tenant_id());
  GRANT SELECT, INSERT, DELETE ON shipment_assignees TO shiply_app;
`;

const run = (sequelize, sql) =>
  sequelize.transaction((transaction) => sequelize.query(sql, { transaction }));

export async function up({ sequelize }) {
  await run(sequelize, UP);
}

export async function down({ sequelize }) {
  await run(sequelize, 'DROP TABLE IF EXISTS shipment_assignees;');
}
