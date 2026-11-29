-- Revolution Game: who's active, the players list, and inactivity alerts (RULES.md §2.5, §13).

-- When the player last did something on the site (a page load, click, key press,
-- a move or a message). Background polling doesn't count.
ALTER TABLE players ADD COLUMN last_active_at TEXT;
UPDATE players SET last_active_at = (SELECT MAX(last_seen_at) FROM sessions s WHERE s.player_id = players.id);

-- Don't send email/ntfy alerts while the player is active on the site (off by default).
ALTER TABLE players ADD COLUMN alert_quiet_when_active INTEGER NOT NULL DEFAULT 0;

-- In-game inactivity alert: minutes before a timeout in your turn (0 = off).
ALTER TABLE players ADD COLUMN inactivity_alert_minutes INTEGER NOT NULL DEFAULT 5;

-- Site settings that admins can change on the admin page.
CREATE TABLE settings (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
-- How long after their last action a player still counts as active.
INSERT INTO settings (key, value) VALUES ('active_minutes', '15');
