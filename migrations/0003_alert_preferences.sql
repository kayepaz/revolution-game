-- Revolution Game: alert preferences (RULES.md §13).
-- Email alerts can be turned on or off per type. All on by default.

ALTER TABLE players ADD COLUMN alert_email_turn       INTEGER NOT NULL DEFAULT 1 CHECK (alert_email_turn IN (0, 1));
ALTER TABLE players ADD COLUMN alert_email_game_start INTEGER NOT NULL DEFAULT 1 CHECK (alert_email_game_start IN (0, 1));
ALTER TABLE players ADD COLUMN alert_email_game_end   INTEGER NOT NULL DEFAULT 1 CHECK (alert_email_game_end IN (0, 1));

-- When the player last sent themselves a test ntfy alert (limits the test button).
ALTER TABLE players ADD COLUMN ntfy_test_at TEXT;
