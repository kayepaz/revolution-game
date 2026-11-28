-- Revolution Game: passwordless accounts (RULES.md §2).
-- Players log in with a one-time code sent to their email. No passwords.
--
-- Safe whether or not 0001 has already been applied to the live database:
-- wrangler applies any missing migrations in order.

-- Changed in place rather than rebuilt, so the foreign keys from sessions,
-- games and game_players keep working if any rows already exist.

ALTER TABLE players DROP COLUMN password_hash;
ALTER TABLE players ADD COLUMN is_admin   INTEGER NOT NULL DEFAULT 0 CHECK (is_admin IN (0, 1));
ALTER TABLE players ADD COLUMN banned_at  TEXT;
ALTER TABLE players ADD COLUMN ban_reason TEXT;

-- Email: required and unique, ignoring case (one account per email).
-- SQLite can't add NOT NULL to an existing column, so triggers enforce it.
CREATE UNIQUE INDEX idx_players_email ON players(email COLLATE NOCASE);
CREATE TRIGGER players_email_required_insert BEFORE INSERT ON players
  WHEN NEW.email IS NULL OR NEW.email = ''
  BEGIN SELECT RAISE(ABORT, 'email is required'); END;
CREATE TRIGGER players_email_required_update BEFORE UPDATE OF email ON players
  WHEN NEW.email IS NULL OR NEW.email = ''
  BEGIN SELECT RAISE(ABORT, 'email is required'); END;

-- Sessions now track last use, for the 30-day sliding expiry.
ALTER TABLE sessions ADD COLUMN last_seen_at TEXT;

-- One-time email codes for sign-up, login and email change.
-- Only the code's hash is stored. A row is spent when used_at is set,
-- cancelled when attempts reaches 5, and dead after expires_at.
CREATE TABLE login_codes (
  id         TEXT    PRIMARY KEY,                -- random id, also salts the hash
  purpose    TEXT    NOT NULL CHECK (purpose IN ('signup','login','change_email')),
  email      TEXT    NOT NULL COLLATE NOCASE,    -- where the code was sent
  name       TEXT,                               -- signup: requested name
  player_id  INTEGER REFERENCES players(id) ON DELETE CASCADE, -- login / change_email
  code_hash  TEXT    NOT NULL,
  attempts   INTEGER NOT NULL DEFAULT 0,
  ip         TEXT,
  created_at TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  expires_at TEXT    NOT NULL,
  used_at    TEXT
);
CREATE INDEX idx_login_codes_email ON login_codes(email, created_at);
CREATE INDEX idx_login_codes_ip    ON login_codes(ip, created_at);
