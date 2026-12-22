import { closeDatabasePool, pool } from "../config/database.js";

// Migration 075_wipro_calls.sql — the Wipro tab: messages of two WhatsApp groups and the calls
// in them. See the .sql file. Inlined because the deploy image does not ship infra/.
const sqlQueries = [
  `CREATE TABLE IF NOT EXISTS wipro_messages (
  id           TEXT PRIMARY KEY,
  group_name   TEXT NOT NULL,
  sender       TEXT NOT NULL DEFAULT '',
  kind         TEXT NOT NULL,
  body         TEXT NOT NULL DEFAULT '',
  quoted_id    TEXT,
  quoted_body  TEXT NOT NULL DEFAULT '',
  sent_at      TIMESTAMPTZ NOT NULL,
  deleted_at   TIMESTAMPTZ,
  ticket_ids   TEXT[] NOT NULL DEFAULT '{}',
  saved_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);`,
  `CREATE INDEX IF NOT EXISTS wipro_messages_ticket_idx ON wipro_messages USING GIN (ticket_ids);`,
  `CREATE INDEX IF NOT EXISTS wipro_messages_sent_idx ON wipro_messages (group_name, sent_at);`,
  `CREATE TABLE IF NOT EXISTS wipro_calls (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  ticket_id   TEXT NOT NULL UNIQUE,
  group_name  TEXT NOT NULL,
  raised_at   TIMESTAMPTZ NOT NULL,
  raised_by   TEXT NOT NULL DEFAULT '',
  problem     TEXT NOT NULL DEFAULT '',
  customer    TEXT NOT NULL DEFAULT '',
  phone       TEXT NOT NULL DEFAULT '',
  address     TEXT NOT NULL DEFAULT '',
  details     JSONB NOT NULL DEFAULT '[]',
  engineer    TEXT NOT NULL DEFAULT '',
  status      TEXT NOT NULL DEFAULT '',
  remarks     TEXT NOT NULL DEFAULT '',
  closed_at   TIMESTAMPTZ,
  closed_by   TEXT NOT NULL DEFAULT '',
  updated_at  TIMESTAMPTZ,
  updated_by  TEXT NOT NULL DEFAULT ''
);`,
  `CREATE TABLE IF NOT EXISTS wipro_reader (
  id                SMALLINT PRIMARY KEY CHECK (id = 1),
  state             TEXT NOT NULL DEFAULT '',
  detail            TEXT NOT NULL DEFAULT '',
  phone             TEXT NOT NULL DEFAULT '',
  groups            JSONB NOT NULL DEFAULT '[]',
  reported_at       TIMESTAMPTZ,
  link_code         TEXT,
  link_phone        TEXT NOT NULL DEFAULT '',
  link_requested_at TIMESTAMPTZ,
  rules_version     INTEGER NOT NULL DEFAULT 0
);`,
  `INSERT INTO wipro_reader (id) VALUES (1) ON CONFLICT (id) DO NOTHING;`,
];

async function run(): Promise<void> {
  const client = await pool.connect();
  try {
    for (const query of sqlQueries) {
      await client.query(query);
    }
    console.log("Applied migration 075_wipro_calls.sql");
  } catch (error) {
    console.error("Migration failed:", error);
    throw error;
  } finally {
    client.release();
  }
}

run()
  .catch((error: unknown) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => {
    void closeDatabasePool();
  });
