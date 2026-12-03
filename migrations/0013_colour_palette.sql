-- FR-24: each player's map colours (RULES.md §13.3): a palette for colour blindness, and patterns and shapes.
-- Only changes what that player sees.
ALTER TABLE players ADD COLUMN palette TEXT NOT NULL DEFAULT 'default';
ALTER TABLE players ADD COLUMN patterns INTEGER NOT NULL DEFAULT 0;
