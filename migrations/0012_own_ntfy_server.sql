-- Players' own ntfy servers (RULES.md §13): the server's address (NULL = ntfy.sh) and an optional
-- access token, encrypted with the NTFY_KEY secret (src/ntfy.ts). The token is never sent back to the browser.
ALTER TABLE players ADD COLUMN ntfy_server TEXT;
ALTER TABLE players ADD COLUMN ntfy_token_enc TEXT;
