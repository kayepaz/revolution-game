-- How each player's last ntfy alert went (RULES.md §13): a failed one is shown on their preferences page,
-- so a rejected alert (for example ntfy.sh limiting messages) is never silently lost.
ALTER TABLE players ADD COLUMN ntfy_last_ok_at TEXT;
ALTER TABLE players ADD COLUMN ntfy_last_error TEXT;
ALTER TABLE players ADD COLUMN ntfy_last_error_at TEXT;
