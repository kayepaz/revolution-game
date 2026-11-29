-- One row per usage email sent to the admins: a meter (e.g. d1RowsWritten) passing
-- 80% or 95% of a Cloudflare free-plan limit on a UTC day (src/usage.ts).
-- Rows older than 7 days are deleted by the daily clean-up.
CREATE TABLE usage_alerts (
  day TEXT NOT NULL,
  meter TEXT NOT NULL,
  level INTEGER NOT NULL,
  sent_at TEXT NOT NULL,
  PRIMARY KEY (day, meter, level)
);
