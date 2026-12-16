-- Emails sent per UTC day (src/email.ts), to watch Cloudflare Email Sending's daily quota
-- (INFRASTRUCTURE.md → Email limits). Kept for 90 days by the daily clean-up.
CREATE TABLE email_days (
  day          TEXT    PRIMARY KEY,           -- YYYY-MM-DD, UTC
  sent         INTEGER NOT NULL DEFAULT 0,    -- accepted by Cloudflare
  skipped      INTEGER NOT NULL DEFAULT 0,    -- alert emails held back to keep room for login codes
  refused      INTEGER NOT NULL DEFAULT 0,    -- refused because the daily quota was used up
  limit_hit_at TEXT                           -- when Cloudflare first refused for the quota that day
);
