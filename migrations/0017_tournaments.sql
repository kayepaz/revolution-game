-- FR-3: tournaments (TOURNAMENT_RULES.md, RULES.md §17).

CREATE TABLE tournaments (
  id               TEXT    PRIMARY KEY,
  name             TEXT    NOT NULL,
  description      TEXT    NOT NULL DEFAULT '',
  -- elimination: games of `size`, winners advance. round_robin: everyone plays everyone in 2-player games.
  -- groups: groups of `size` play round robin; each group's best goes to a final.
  format           TEXT    NOT NULL CHECK (format IN ('elimination','round_robin','groups')),
  size             INTEGER,                       -- game size (elimination) or group size (groups)
  places           INTEGER NOT NULL,
  config_json      TEXT    NOT NULL,              -- the game settings every game uses
  status           TEXT    NOT NULL DEFAULT 'signup' CHECK (status IN ('signup','running','finished','cancelled')),
  signup_closes_at TEXT    NOT NULL,
  created_by       INTEGER NOT NULL REFERENCES players(id),
  created_at       TEXT    NOT NULL,
  started_at       TEXT,
  finished_at      TEXT,
  winner_id        INTEGER REFERENCES players(id),
  players_used     INTEGER,                       -- how many played (the most that fit, §17.2)
  table_size       INTEGER                        -- elimination: the game size actually used
);
CREATE INDEX idx_tournaments_status ON tournaments(status, signup_closes_at);

-- Who signed up, in order (seq). Before the start everyone is 'signed_up': the first `places` are in,
-- the rest are the waiting list. Leaving deletes the row.
CREATE TABLE tournament_entries (
  tournament_id TEXT    NOT NULL REFERENCES tournaments(id) ON DELETE CASCADE,
  player_id     INTEGER NOT NULL REFERENCES players(id),
  seq           INTEGER NOT NULL,
  signed_up_at  TEXT    NOT NULL,
  status        TEXT    NOT NULL DEFAULT 'signed_up'
                CHECK (status IN ('signed_up','playing','out','withdrawn','not_placed','winner')),
  seed          INTEGER,                          -- 1 = highest rating at the start
  grp           INTEGER,                          -- groups format: group number (0 = A)
  rating_at_start REAL,
  PRIMARY KEY (tournament_id, player_id)
);
CREATE INDEX idx_tournament_entries_player ON tournament_entries(player_id);

-- Every game of a tournament, planned or played. A slot is created 'waiting' (players not known yet),
-- becomes 'playing' with its game, and 'done' with a winner (or a walkover: no game, one player left).
CREATE TABLE tournament_slots (
  tournament_id TEXT    NOT NULL REFERENCES tournaments(id) ON DELETE CASCADE,
  round         INTEGER NOT NULL,
  slot          INTEGER NOT NULL,
  kind          TEXT    NOT NULL CHECK (kind IN ('round','group','playoff','final')),
  grp           INTEGER,
  status        TEXT    NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting','starting','playing','done')),
  players_json  TEXT,                             -- who plays it, once known
  game_id       TEXT    UNIQUE REFERENCES games(id) ON DELETE SET NULL,
  winner_id     INTEGER REFERENCES players(id),
  finished_at   TEXT,
  PRIMARY KEY (tournament_id, round, slot)
);

-- What's happened, for the tournament's page (§17.5).
CREATE TABLE tournament_log (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  tournament_id TEXT    NOT NULL REFERENCES tournaments(id) ON DELETE CASCADE,
  at            TEXT    NOT NULL,
  text          TEXT    NOT NULL,
  game_id       TEXT
);
CREATE INDEX idx_tournament_log ON tournament_log(tournament_id, id);
