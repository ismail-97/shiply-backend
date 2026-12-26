// A company's list of flight numbers with their usual airline, route and times of day. It only
// speeds up filling in a new flight: flights never point at a template, and editing one changes
// nothing that already exists.

const UP = `
  CREATE TABLE flight_templates (
    id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id           uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    airline_id          uuid NOT NULL,
    flight_number       text NOT NULL CHECK (flight_number ~ '^[A-Z0-9]{1,8}$'),
    origin_country      char(2) NOT NULL REFERENCES countries(code),
    origin_city         text NOT NULL CHECK (length(btrim(origin_city)) BETWEEN 1 AND 100),
    origin_airport      char(3) CHECK (origin_airport ~ '^[A-Z]{3}$'),
    destination_country char(2) NOT NULL REFERENCES countries(code),
    destination_city    text NOT NULL CHECK (length(btrim(destination_city)) BETWEEN 1 AND 100),
    destination_airport char(3) CHECK (destination_airport ~ '^[A-Z]{3}$'),
    -- Airport wall-clock time of day, as on the ticket.
    departs_time        text NOT NULL CHECK (departs_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
    arrives_time        text NOT NULL CHECK (arrives_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
    -- Days after departure that the flight lands: 1 for one that crosses midnight.
    arrival_day_offset  smallint NOT NULL DEFAULT 0 CHECK (arrival_day_offset BETWEEN 0 AND 2),
    archived_at         timestamptz,
    created_at          timestamptz NOT NULL DEFAULT now(),
    updated_at          timestamptz NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, id),
    FOREIGN KEY (tenant_id, airline_id) REFERENCES airlines (tenant_id, id)
  );
  CREATE INDEX flight_templates_tenant_archived_idx ON flight_templates (tenant_id, archived_at);
  CREATE INDEX flight_templates_airline_idx ON flight_templates (airline_id);
  CREATE UNIQUE INDEX flight_templates_active_unique_idx
    ON flight_templates (tenant_id, flight_number) WHERE archived_at IS NULL;

  ALTER TABLE flight_templates ENABLE ROW LEVEL SECURITY;
  ALTER TABLE flight_templates FORCE  ROW LEVEL SECURITY;
  CREATE POLICY flight_templates_isolation ON flight_templates
    USING      (tenant_id = app_tenant_id())
    WITH CHECK (tenant_id = app_tenant_id());
  GRANT SELECT, INSERT, UPDATE, DELETE ON flight_templates TO shiply_app;
`;

const run = (sequelize, sql) =>
  sequelize.transaction((transaction) => sequelize.query(sql, { transaction }));

export async function up({ sequelize }) {
  await run(sequelize, UP);
}

export async function down({ sequelize }) {
  await run(sequelize, 'DROP TABLE IF EXISTS flight_templates;');
}
