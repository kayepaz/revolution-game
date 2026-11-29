-- Revolution Game: chat and messages (RULES.md §13.1).
--
-- One message system, split into channels:
--   game    one per game; anyone who can open the game page can read and post
--   system  one per player; turn, game and round notices, and admin announcements
--   direct  one per pair of players (or per pair per game, for anonymous games)

CREATE TABLE chat_channels (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  kind        TEXT    NOT NULL CHECK (kind IN ('game','system','direct')),
  -- game: the game. direct: the anonymous game the chat was started from, if any.
  game_id     TEXT    REFERENCES games(id) ON DELETE CASCADE,
  -- system: whose channel it is.
  owner_id    INTEGER REFERENCES players(id),
  -- direct: "<lower id>:<higher id>", plus ":<game id>" when started in an anonymous game.
  pair_key    TEXT,
  created_at  TEXT    NOT NULL
);
CREATE UNIQUE INDEX ux_chat_game   ON chat_channels(game_id)  WHERE kind = 'game';
CREATE UNIQUE INDEX ux_chat_system ON chat_channels(owner_id) WHERE kind = 'system';
CREATE UNIQUE INDEX ux_chat_pair   ON chat_channels(pair_key) WHERE kind = 'direct';

-- Who is part of a channel (shown in their drawer and filter), and what they have read.
CREATE TABLE chat_members (
  channel_id   INTEGER NOT NULL REFERENCES chat_channels(id) ON DELETE CASCADE,
  player_id    INTEGER NOT NULL REFERENCES players(id),
  joined_at    TEXT    NOT NULL,
  last_read_id INTEGER NOT NULL DEFAULT 0,
  -- direct: an email/ntfy alert went out and they haven't read the chat since (one alert per conversation).
  alerted      INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (channel_id, player_id)
);
CREATE INDEX idx_chat_members_player ON chat_members(player_id);

CREATE TABLE chat_messages (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  channel_id  INTEGER NOT NULL REFERENCES chat_channels(id) ON DELETE CASCADE,
  author_id   INTEGER REFERENCES players(id),   -- NULL: a system message
  body        TEXT    NOT NULL,                 -- emptied when deleted
  game_id     TEXT,                             -- system messages: the game they link to
  created_at  TEXT    NOT NULL,
  edited_at   TEXT,
  deleted_at  TEXT,
  deleted_by  INTEGER
);
CREATE INDEX idx_chat_messages_channel ON chat_messages(channel_id, id);
CREATE INDEX idx_chat_messages_author  ON chat_messages(author_id, created_at);

-- Blocks: the blocked player can't message the blocker, and the blocker doesn't see their messages.
CREATE TABLE chat_blocks (
  player_id   INTEGER NOT NULL REFERENCES players(id),
  blocked_id  INTEGER NOT NULL REFERENCES players(id),
  -- The chat they were blocked from, so an anonymous player stays "Player 3 (Game)" in the list.
  channel_id  INTEGER REFERENCES chat_channels(id) ON DELETE SET NULL,
  created_at  TEXT    NOT NULL,
  PRIMARY KEY (player_id, blocked_id)
);

-- Email/ntfy alert for a new direct message (on by default).
ALTER TABLE players ADD COLUMN alert_dm INTEGER NOT NULL DEFAULT 1;
