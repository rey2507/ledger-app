CREATE TABLE IF NOT EXISTS staging_otp_relays (phone TEXT PRIMARY KEY, code TEXT NOT NULL, expires_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS request_rate_limits (bucket_key TEXT PRIMARY KEY, window_started_at TEXT NOT NULL, request_count INTEGER NOT NULL CHECK (request_count >= 0));
CREATE INDEX IF NOT EXISTS staging_otp_relays_expires_at_idx ON staging_otp_relays (expires_at);
CREATE INDEX IF NOT EXISTS request_rate_limits_window_idx ON request_rate_limits (window_started_at);
