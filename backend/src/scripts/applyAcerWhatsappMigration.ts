import { closeDatabasePool, pool } from "../config/database.js";

// Migration 076_acer_whatsapp.sql — Acer calls from the WhatsApp group "Renderways- Acer": its
// messages, the cases in them and what was done with each. See the .sql file. Inlined because
// the deploy image does not ship infra/.
const sqlQueries = [
  `CREATE TABLE IF NOT EXISTS acer_whatsapp_messages (
  id          TEXT PRIMARY KEY,
  group_name  TEXT NOT NULL,
  sender      TEXT NOT NULL DEFAULT '',
  kind        TEXT NOT NULL,
  body        TEXT NOT NULL DEFAULT '',
  sent_at     TIMESTAMPTZ NOT NULL,
  deleted_at  TIMESTAMPTZ,
  read_at     TIMESTAMPTZ,
  saved_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);`,
  `CREATE INDEX IF NOT EXISTS acer_whatsapp_messages_unread_idx
  ON acer_whatsapp_messages (sent_at) WHERE read_at IS NULL;`,
  `CREATE TABLE IF NOT EXISTS acer_whatsapp_cases (
  case_id        TEXT PRIMARY KEY,
  message_id     TEXT NOT NULL,
  group_name     TEXT NOT NULL,
  sender         TEXT NOT NULL DEFAULT '',
  sent_at        TIMESTAMPTZ NOT NULL,
  fields         JSONB NOT NULL DEFAULT '{}',
  region_code    TEXT NOT NULL DEFAULT '',
  region_reason  TEXT NOT NULL DEFAULT '',
  outcome        TEXT NOT NULL CHECK (outcome IN ('added', 'open', 'old', 'check', 'dismissed')),
  reason         TEXT NOT NULL DEFAULT '',
  brand_call_id  TEXT,
  decided_by     TEXT NOT NULL DEFAULT '',
  decided_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);`,
  `CREATE INDEX IF NOT EXISTS acer_whatsapp_cases_outcome_idx
  ON acer_whatsapp_cases (outcome, sent_at DESC);`,
  `CREATE TABLE IF NOT EXISTS acer_whatsapp_reader (
  id       SMALLINT PRIMARY KEY CHECK (id = 1),
  groups   JSONB NOT NULL DEFAULT '[]',
  read_at  TIMESTAMPTZ
);`,
];

async function run(): Promise<void> {
  const client = await pool.connect();
  try {
    for (const query of sqlQueries) {
      await client.query(query);
    }
    console.log("Applied migration 076_acer_whatsapp.sql");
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
