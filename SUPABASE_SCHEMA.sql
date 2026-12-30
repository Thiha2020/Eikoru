-- Run this entire script in the Supabase SQL Editor before the first app start.
-- It creates the tables used by Image Vault.

CREATE TABLE IF NOT EXISTS users (
  id            SERIAL PRIMARY KEY,
  username      TEXT    NOT NULL UNIQUE,
  password_hash TEXT    NOT NULL,
  role          TEXT    NOT NULL CHECK (role IN ('admin', 'user')),
  is_active     INTEGER NOT NULL DEFAULT 1,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS files (
  id            SERIAL PRIMARY KEY,
  code          TEXT    NOT NULL UNIQUE,
  code_number   INTEGER NOT NULL,
  code_year     INTEGER NOT NULL,
  title         TEXT,
  note          TEXT,
  original_name TEXT    NOT NULL,
  file_id       TEXT    UNIQUE,               -- Google Drive fileId (primary storage)
  md5_checksum  TEXT,                          -- MD5 checksum for integrity verification
  storage_path  TEXT,                          -- Logical path (year/code.ext), for reference only
  mime_type     TEXT    NOT NULL,
  size_bytes    INTEGER NOT NULL,
  uploaded_by   INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_files_year_number ON files(code_year, code_number);
CREATE INDEX IF NOT EXISTS idx_files_file_id ON files(file_id);

CREATE TABLE IF NOT EXISTS sessions (
  sid        TEXT PRIMARY KEY,
  sess       TEXT    NOT NULL,
  expires_at BIGINT  NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_sessions_expires ON sessions(expires_at);

-- RLS is disabled by default for the service role key (used by this app).
-- The service role key bypasses RLS, so no policies are needed.
