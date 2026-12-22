-- The Wipro tab of the Open Call Report (asked for on 21 Dec 2026): calls that Wipro raises in
-- two WhatsApp groups.
--
-- A program of its own (backend/src/worker/wiproWhatsappWorker.ts) stays linked to WhatsApp Web,
-- reads those groups and writes here. It never sends anything.
--
--   wipro_messages  every message of the groups as it was written, so that one the rules cannot
--                   make sense of is still there for a person to read. ticket_ids are the calls
--                   it is about, id and quoted_id WhatsApp's own ids of it and of the message it
--                   answers. deleted_at: when it was found deleted in WhatsApp; the text stays.
--   wipro_calls     one row per ticket, made from its messages. engineer, status, remarks and
--                   closed_* belong to the people who work the call, and the reader never
--                   touches them.
--   wipro_reader    one row: how the reader is doing, and the code that links it to a phone.
--
-- Not in brand_calls: every ticket there without "ACER-" counts as an HP call, so these would
-- land in HP's list, counts and Payroll.
--
-- Fully ADDITIVE: three new tables, so a re-run at boot is a no-op that locks nothing.

CREATE TABLE IF NOT EXISTS wipro_messages (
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
);

CREATE INDEX IF NOT EXISTS wipro_messages_ticket_idx ON wipro_messages USING GIN (ticket_ids);
CREATE INDEX IF NOT EXISTS wipro_messages_sent_idx ON wipro_messages (group_name, sent_at);

CREATE TABLE IF NOT EXISTS wipro_calls (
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
);

CREATE TABLE IF NOT EXISTS wipro_reader (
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
);

INSERT INTO wipro_reader (id) VALUES (1) ON CONFLICT (id) DO NOTHING;
