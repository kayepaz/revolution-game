-- Revolution Game: each alert type can be turned on or off per method (email, ntfy) (RULES.md §13).
-- Before this, ntfy got every alert when a topic was set, and one switch covered
-- direct-message email and ntfy together.

ALTER TABLE players ADD COLUMN alert_ntfy_turn INTEGER NOT NULL DEFAULT 1;
ALTER TABLE players ADD COLUMN alert_ntfy_game_start INTEGER NOT NULL DEFAULT 1;
ALTER TABLE players ADD COLUMN alert_ntfy_game_end INTEGER NOT NULL DEFAULT 1;

-- Direct messages: alert_dm stays the email switch; ntfy starts out the same as it.
ALTER TABLE players ADD COLUMN alert_ntfy_dm INTEGER NOT NULL DEFAULT 1;
UPDATE players SET alert_ntfy_dm = alert_dm;

-- In-game inactivity alert: on/off per method. inactivity_alert_minutes is now only
-- how early (1–60); players who had it at 0 (off) get both methods off.
ALTER TABLE players ADD COLUMN alert_email_inactivity INTEGER NOT NULL DEFAULT 1;
ALTER TABLE players ADD COLUMN alert_ntfy_inactivity INTEGER NOT NULL DEFAULT 1;
UPDATE players SET alert_email_inactivity = 0, alert_ntfy_inactivity = 0, inactivity_alert_minutes = 5 WHERE inactivity_alert_minutes = 0;
