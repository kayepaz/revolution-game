-- Revolution Game: "someone joined my game" alert for game creators (RULES.md §13), on/off per method.
ALTER TABLE players ADD COLUMN alert_email_join INTEGER NOT NULL DEFAULT 1;
ALTER TABLE players ADD COLUMN alert_ntfy_join INTEGER NOT NULL DEFAULT 1;
ALTER TABLE players ADD COLUMN alert_browser_join INTEGER NOT NULL DEFAULT 1;
