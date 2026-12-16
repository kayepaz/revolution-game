-- FR-8: open sign-up (RULES.md §2.2, §2.6).

-- Deleting your account (§2.6): the row stays (games, ratings and results point at it) but is emptied
-- and renamed "Deleted player <id>"; deleted_at marks it.
ALTER TABLE players ADD COLUMN deleted_at TEXT;

-- Login codes gain a purpose: confirming an account deletion. SQLite can't change a CHECK, so the table
-- is rebuilt (codes only live a day; any in flight are copied over).
CREATE TABLE login_codes_new (
  id         TEXT    PRIMARY KEY,
  purpose    TEXT    NOT NULL CHECK (purpose IN ('signup','login','change_email','delete_account')),
  email      TEXT    NOT NULL COLLATE NOCASE,
  name       TEXT,
  player_id  INTEGER REFERENCES players(id) ON DELETE CASCADE,
  code_hash  TEXT    NOT NULL,
  attempts   INTEGER NOT NULL DEFAULT 0,
  ip         TEXT,
  created_at TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  expires_at TEXT    NOT NULL,
  used_at    TEXT
);
INSERT INTO login_codes_new (id, purpose, email, name, player_id, code_hash, attempts, ip, created_at, expires_at, used_at)
  SELECT id, purpose, email, name, player_id, code_hash, attempts, ip, created_at, expires_at, used_at FROM login_codes;
DROP TABLE login_codes;
ALTER TABLE login_codes_new RENAME TO login_codes;
CREATE INDEX idx_login_codes_email ON login_codes(email, created_at);
CREATE INDEX idx_login_codes_ip    ON login_codes(ip, created_at);
