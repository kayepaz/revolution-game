-- Revolution Game: initial D1 schema (RULES.md §2, §3, §4, §13).
-- Live game state does NOT live here; it lives in each game's Durable Object.

-- §2 Player accounts
CREATE TABLE players (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  name          TEXT    NOT NULL UNIQUE COLLATE NOCASE,
  password_hash TEXT    NOT NULL,
  email         TEXT,
  ntfy_topic    TEXT,
  created_at    TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  last_login_at TEXT,
  login_count   INTEGER NOT NULL DEFAULT 0,
  games_played  INTEGER NOT NULL DEFAULT 0,
  wins          INTEGER NOT NULL DEFAULT 0,
  losses        INTEGER NOT NULL DEFAULT 0
);

-- Login sessions (token stored hashed)
CREATE TABLE sessions (
  token_hash TEXT    PRIMARY KEY,
  player_id  INTEGER NOT NULL REFERENCES players(id) ON DELETE CASCADE,
  created_at TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  expires_at TEXT    NOT NULL
);
CREATE INDEX idx_sessions_player ON sessions(player_id);

-- §3/§4 Games. id is also the Durable Object name for the game.
-- config_json is written once at creation and never updated (§3: games cannot be edited).
CREATE TABLE games (
  id          TEXT    PRIMARY KEY,
  creator_id  INTEGER NOT NULL REFERENCES players(id),
  status      TEXT    NOT NULL DEFAULT 'lobby'
              CHECK (status IN ('lobby','active','finished','cancelled')),
  config_json TEXT    NOT NULL,
  map_id      TEXT,            -- resolved map once started (Random resolved at start)
  min_players INTEGER NOT NULL CHECK (min_players BETWEEN 2 AND 10),
  max_players INTEGER NOT NULL CHECK (max_players BETWEEN 2 AND 10 AND max_players >= min_players),
  created_at  TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  started_at  TEXT,
  finished_at TEXT,
  winner_id   INTEGER REFERENCES players(id)
);
CREATE INDEX idx_games_status ON games(status, created_at);

-- Players in a game. slot = join order (used for anonymous names, §4.3).
CREATE TABLE game_players (
  game_id   TEXT    NOT NULL REFERENCES games(id) ON DELETE CASCADE,
  player_id INTEGER NOT NULL REFERENCES players(id),
  slot      INTEGER NOT NULL,
  joined_at TEXT    NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  result    TEXT    CHECK (result IN ('won','lost','resigned','removed')),
  PRIMARY KEY (game_id, player_id),
  UNIQUE (game_id, slot)
);
CREATE INDEX idx_game_players_player ON game_players(player_id);
