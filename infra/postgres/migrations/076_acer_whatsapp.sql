-- Acer calls from WhatsApp (asked for on 22 Dec 2026): the cases Acer posts in the WhatsApp group
-- "Renderways- Acer" become OpenCall Acer calls by themselves.
--
-- The Wipro reader (backend/src/worker/wiproWhatsappWorker.ts), already linked to WhatsApp Web,
-- reads this group too and writes its messages here, never into the wipro_* tables. The API
-- (backend/src/services/acerWhatsapp/acerWhatsappJob.ts) reads each new message with the rules of
-- "+ Add Acer calls" and saves every new case as an Acer call, as that button does.
--
--   acer_whatsapp_messages  every message of the group as it was written. read_at: when the API
--                           read it; NULL until then, and again once it is edited.
--   acer_whatsapp_cases     one row per case seen in the group, and what was done with it:
--                             added      saved as a new Acer call (brand_call_id)
--                             open       already an open call in OpenCall: nothing to do
--                             old        closed or deleted in OpenCall after it was posted
--                             check      for a person: no branch could be picked, the line could
--                                        not be read, or a closed or deleted case was posted
--                                        again. Nothing is reopened by itself.
--                             dismissed  a person said to leave it
--                           fields: the call as read from the message, for that person.
--   acer_whatsapp_reader    one row: which groups the reader found, and when it last read them.
--
-- Fully ADDITIVE: three new tables, so a re-run at boot is a no-op that locks nothing.

CREATE TABLE IF NOT EXISTS acer_whatsapp_messages (
  id          TEXT PRIMARY KEY,
  group_name  TEXT NOT NULL,
  sender      TEXT NOT NULL DEFAULT '',
  kind        TEXT NOT NULL,
  body        TEXT NOT NULL DEFAULT '',
  sent_at     TIMESTAMPTZ NOT NULL,
  deleted_at  TIMESTAMPTZ,
  read_at     TIMESTAMPTZ,
  saved_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS acer_whatsapp_messages_unread_idx
  ON acer_whatsapp_messages (sent_at) WHERE read_at IS NULL;

CREATE TABLE IF NOT EXISTS acer_whatsapp_cases (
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
);

CREATE INDEX IF NOT EXISTS acer_whatsapp_cases_outcome_idx
  ON acer_whatsapp_cases (outcome, sent_at DESC);

CREATE TABLE IF NOT EXISTS acer_whatsapp_reader (
  id       SMALLINT PRIMARY KEY CHECK (id = 1),
  groups   JSONB NOT NULL DEFAULT '[]',
  read_at  TIMESTAMPTZ
);
