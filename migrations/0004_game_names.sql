-- Revolution Game: every game has a name, chosen by its creator (RULES.md §3).
-- Games created before this get "Untitled game".

ALTER TABLE games ADD COLUMN name TEXT NOT NULL DEFAULT '';
UPDATE games SET name = 'Untitled game' WHERE name = '';
