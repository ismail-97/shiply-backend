// Staff notes on a shipment or ticket. A note is a chat message that is not in the conversation, so
// a message moved to the notes keeps its author, time and files, and can be moved back.
//
// The notes typed in the shipment and ticket forms get an author too.

const authorOf = (entity) => `
  UPDATE ${entity}s r SET notes_by = a.author
    FROM (
      SELECT target_id, min(actor_user_id::text)::uuid AS author
        FROM audit_logs
       WHERE action IN ('${entity}.created', '${entity}.updated')
         AND metadata -> 'fields' @> '["notes"]' AND actor_user_id IS NOT NULL
       GROUP BY target_id
      -- Saved by several people: nobody knows who wrote it, so nobody is named.
      HAVING count(DISTINCT actor_user_id) = 1
    ) a
   WHERE a.target_id = r.id::text AND r.notes IS NOT NULL;
`;

const UP = `
  ALTER TABLE chat_messages
    ADD COLUMN is_note boolean NOT NULL DEFAULT false,
    -- Set when it was written in the chat first.
    ADD COLUMN moved_at timestamptz,
    ADD COLUMN moved_by uuid REFERENCES users(id),
    ADD COLUMN archived_at timestamptz,
    ADD CONSTRAINT chat_messages_moved_check
      CHECK ((moved_at IS NULL) = (moved_by IS NULL) AND (is_note OR moved_at IS NULL)),
    -- The conversation itself is never deleted.
    ADD CONSTRAINT chat_messages_archived_check CHECK (is_note OR archived_at IS NULL);
  GRANT UPDATE (is_note, moved_at, moved_by, archived_at) ON chat_messages TO shiply_app;

  ALTER TABLE shipments ADD COLUMN notes_by uuid REFERENCES users(id);
  ALTER TABLE tickets   ADD COLUMN notes_by uuid REFERENCES users(id);

  -- Without FORCE the owner reads every company's rows, even where it is not a superuser.
  ALTER TABLE shipments  NO FORCE ROW LEVEL SECURITY;
  ALTER TABLE tickets    NO FORCE ROW LEVEL SECURITY;
  ALTER TABLE audit_logs NO FORCE ROW LEVEL SECURITY;
  ${authorOf('shipment')}
  ${authorOf('ticket')}
  ALTER TABLE shipments  FORCE ROW LEVEL SECURITY;
  ALTER TABLE tickets    FORCE ROW LEVEL SECURITY;
  ALTER TABLE audit_logs FORCE ROW LEVEL SECURITY;
`;

// Notes go (back) to the conversation they belong to, so nothing anyone wrote is lost.
const DOWN = `
  ALTER TABLE tickets   DROP COLUMN notes_by;
  ALTER TABLE shipments DROP COLUMN notes_by;
  ALTER TABLE chat_messages
    DROP COLUMN archived_at,
    DROP COLUMN moved_by,
    DROP COLUMN moved_at,
    DROP COLUMN is_note;
`;

const run = (sequelize, sql) =>
  sequelize.transaction((transaction) => sequelize.query(sql, { transaction }));

export async function up({ sequelize }) {
  await run(sequelize, UP);
}

export async function down({ sequelize }) {
  await run(sequelize, DOWN);
}
