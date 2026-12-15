-- Messages read out of order (RULES.md §13.1): a player's "it's your turn" notices for a game are marked read
-- when they play in it, even if older System messages are still unread. Unread counts skip these.
-- Rows at or below the chat's last_read_id are no longer needed and are tidied away when the chat is read.
CREATE TABLE chat_reads (
  player_id  INTEGER NOT NULL REFERENCES players(id),
  message_id INTEGER NOT NULL REFERENCES chat_messages(id) ON DELETE CASCADE,
  PRIMARY KEY (player_id, message_id)
);
