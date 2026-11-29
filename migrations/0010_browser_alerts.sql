-- Revolution Game: browser notifications as a third alert method, beside email and ntfy (RULES.md §13).
-- Shown while any page of the site is open in a tab, once the player allows notifications in that browser.
ALTER TABLE players ADD COLUMN alert_browser_turn INTEGER NOT NULL DEFAULT 1;
ALTER TABLE players ADD COLUMN alert_browser_game_start INTEGER NOT NULL DEFAULT 1;
ALTER TABLE players ADD COLUMN alert_browser_game_end INTEGER NOT NULL DEFAULT 1;
ALTER TABLE players ADD COLUMN alert_browser_dm INTEGER NOT NULL DEFAULT 1;
ALTER TABLE players ADD COLUMN alert_browser_inactivity INTEGER NOT NULL DEFAULT 1;
