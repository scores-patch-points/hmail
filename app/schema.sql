CREATE TABLE IF NOT EXISTS campaigns (id TEXT PRIMARY KEY, subject TEXT, body TEXT, created TEXT, status TEXT);
CREATE TABLE IF NOT EXISTS sends (id TEXT PRIMARY KEY, campaign TEXT, email TEXT, status TEXT, sent_at TEXT);
CREATE TABLE IF NOT EXISTS events (id TEXT, type TEXT, url TEXT, at TEXT);
CREATE TABLE IF NOT EXISTS blocked (email TEXT PRIMARY KEY);
CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v TEXT);
CREATE INDEX IF NOT EXISTS sends_campaign ON sends (campaign, status);
CREATE INDEX IF NOT EXISTS events_id ON events (id);
