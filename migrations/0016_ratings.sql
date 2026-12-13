-- FR-7: player ratings (RULES.md §13.4). Pairwise Elo over finished games with a winner.
ALTER TABLE players ADD COLUMN rating REAL NOT NULL DEFAULT 1500;
ALTER TABLE players ADD COLUMN rated_games INTEGER NOT NULL DEFAULT 0;
ALTER TABLE players ADD COLUMN last_rated_at TEXT;
-- Finishing place in a rated game (1 = winner), worked out from the game's log.
ALTER TABLE game_players ADD COLUMN place INTEGER;
-- Each player's rating before and after each rated game: the "+18" after a game, and the Leaderboard's trend.
CREATE TABLE rating_changes (
  game_id   TEXT    NOT NULL REFERENCES games(id) ON DELETE CASCADE,
  player_id INTEGER NOT NULL REFERENCES players(id) ON DELETE CASCADE,
  before    REAL    NOT NULL,
  after     REAL    NOT NULL,
  at        TEXT    NOT NULL,
  PRIMARY KEY (game_id, player_id)
);
CREATE INDEX idx_rating_changes_player ON rating_changes(player_id, at);
