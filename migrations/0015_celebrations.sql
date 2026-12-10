-- FR-21: who has seen the celebration of a won game (RULES.md §13). Everyone who opens a finished
-- game sees it once; a row here means this player has seen it, so it doesn't play again on its own.
CREATE TABLE game_celebrations (
  game_id   TEXT    NOT NULL REFERENCES games(id) ON DELETE CASCADE,
  player_id INTEGER NOT NULL REFERENCES players(id) ON DELETE CASCADE,
  seen_at   TEXT    NOT NULL,
  PRIMARY KEY (game_id, player_id)
);

-- Games won before celebrations existed don't start one by themselves ("Celebrate again" still works).
ALTER TABLE games ADD COLUMN celebrate INTEGER NOT NULL DEFAULT 1;
UPDATE games SET celebrate = 0 WHERE status = 'finished';
