-- Frozen CRM schema from version 1 (before upload_metadata).
CREATE TABLE IF NOT EXISTS identities (
  address TEXT PRIMARY KEY,
  label   TEXT
);

CREATE TABLE IF NOT EXISTS orgs (
  id         INTEGER PRIMARY KEY,
  name       TEXT NOT NULL,
  kind       TEXT NOT NULL,
  tier       TEXT,
  domain     TEXT,
  notes      TEXT,
  snooze_until TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE UNIQUE INDEX IF NOT EXISTS orgs_name ON orgs(name COLLATE NOCASE);

CREATE TABLE IF NOT EXISTS contacts (
  id         INTEGER PRIMARY KEY,
  name       TEXT NOT NULL,
  email      TEXT,
  org_id     INTEGER REFERENCES orgs(id) ON DELETE SET NULL,
  role       TEXT,
  tier       TEXT,
  source     TEXT,
  notes      TEXT,
  kind       TEXT NOT NULL DEFAULT 'person',
  status     TEXT NOT NULL DEFAULT 'unreviewed',
  snooze_until TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE UNIQUE INDEX IF NOT EXISTS contacts_email ON contacts(email COLLATE NOCASE)
  WHERE email IS NOT NULL;
CREATE INDEX IF NOT EXISTS contacts_org ON contacts(org_id);
CREATE INDEX IF NOT EXISTS contacts_status ON contacts(status);

CREATE TABLE IF NOT EXISTS contact_addresses (
  address    TEXT PRIMARY KEY,
  contact_id INTEGER NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  added_at   TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS contact_addresses_contact ON contact_addresses(contact_id);

CREATE TABLE IF NOT EXISTS messages (
  id          INTEGER PRIMARY KEY,
  message_id  TEXT,
  raw_sha256  TEXT NOT NULL,
  raw_gz      BLOB NOT NULL,
  raw_bytes   INTEGER NOT NULL,
  source_file TEXT,
  imported_at TEXT NOT NULL DEFAULT (datetime('now')),
  thread_id   TEXT,
  direction   TEXT,
  addr_from   TEXT,
  from_name   TEXT,
  addr_to     TEXT,
  subject     TEXT,
  sent_at     TEXT,
  body_text   TEXT,
  has_attachments INTEGER NOT NULL DEFAULT 0,
  is_bulk     INTEGER NOT NULL DEFAULT 0
);
CREATE UNIQUE INDEX IF NOT EXISTS messages_sha ON messages(raw_sha256);
CREATE UNIQUE INDEX IF NOT EXISTS messages_mid ON messages(message_id)
  WHERE message_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS messages_thread ON messages(thread_id);
CREATE INDEX IF NOT EXISTS messages_sent ON messages(sent_at);
CREATE INDEX IF NOT EXISTS messages_from ON messages(addr_from COLLATE NOCASE);

CREATE TABLE IF NOT EXISTS pipelines (
  id         INTEGER PRIMARY KEY,
  kind       TEXT NOT NULL,
  org_id     INTEGER REFERENCES orgs(id) ON DELETE SET NULL,
  title      TEXT NOT NULL,
  stage      TEXT NOT NULL,
  opened_at  TEXT NOT NULL DEFAULT (datetime('now')),
  closed_at  TEXT,
  ref        TEXT,
  meta       TEXT NOT NULL DEFAULT '{}',
  notes      TEXT
);
CREATE INDEX IF NOT EXISTS pipelines_kind ON pipelines(kind, stage);
CREATE INDEX IF NOT EXISTS pipelines_org ON pipelines(org_id);

CREATE TABLE IF NOT EXISTS pipeline_contacts (
  pipeline_id INTEGER NOT NULL REFERENCES pipelines(id) ON DELETE CASCADE,
  contact_id  INTEGER NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  role        TEXT,
  PRIMARY KEY (pipeline_id, contact_id)
);

CREATE TABLE IF NOT EXISTS crm_record_keys (
  kind TEXT NOT NULL,
  row_id INTEGER NOT NULL,
  token TEXT NOT NULL DEFAULT (lower(hex(randomblob(16)))),
  PRIMARY KEY (kind, row_id)
);
CREATE TRIGGER IF NOT EXISTS crm_contact_key_new AFTER INSERT ON contacts BEGIN
  INSERT INTO crm_record_keys (kind, row_id) VALUES ('contact', new.id);
END;
CREATE TRIGGER IF NOT EXISTS crm_contact_key_gone AFTER DELETE ON contacts BEGIN
  DELETE FROM crm_record_keys WHERE kind = 'contact' AND row_id = old.id;
END;
CREATE TRIGGER IF NOT EXISTS crm_org_key_new AFTER INSERT ON orgs BEGIN
  INSERT INTO crm_record_keys (kind, row_id) VALUES ('org', new.id);
END;
CREATE TRIGGER IF NOT EXISTS crm_org_key_gone AFTER DELETE ON orgs BEGIN
  DELETE FROM crm_record_keys WHERE kind = 'org' AND row_id = old.id;
END;
INSERT OR IGNORE INTO crm_record_keys (kind, row_id) SELECT 'contact', id FROM contacts;
INSERT OR IGNORE INTO crm_record_keys (kind, row_id) SELECT 'org', id FROM orgs;
