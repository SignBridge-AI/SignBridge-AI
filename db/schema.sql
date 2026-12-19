-- SignBridge AI — Neon PostgreSQL Schema for Custom Gestures
-- Run once in Neon SQL Editor (or let lib/db.js ensure it automatically on first call).

CREATE TABLE IF NOT EXISTS custom_gestures (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id         TEXT NOT NULL,
  name            VARCHAR(24) NOT NULL,
  hands_count     SMALLINT NOT NULL CHECK (hands_count IN (1, 2)),
  vec             REAL[] NOT NULL,
  wrist_dist_norm REAL,
  image_key       TEXT NOT NULL,
  visibility      TEXT NOT NULL DEFAULT 'private' CHECK (visibility IN ('private', 'public')),
  status          TEXT NOT NULL DEFAULT 'approved' CHECK (status IN ('pending', 'approved', 'rejected')),
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT custom_gestures_vec_len CHECK (
    (hands_count = 1 AND array_length(vec, 1) = 78) OR
    (hands_count = 2 AND array_length(vec, 1) = 156)
  ),
  CONSTRAINT custom_gestures_user_name_unique UNIQUE (user_id, name)
);

CREATE INDEX IF NOT EXISTS idx_custom_gestures_public_approved
  ON custom_gestures (created_at DESC)
  WHERE visibility = 'public' AND status = 'approved';

CREATE INDEX IF NOT EXISTS idx_custom_gestures_user
  ON custom_gestures (user_id, created_at DESC);

DO $$ BEGIN
  CREATE TYPE user_role AS ENUM ('user', 'admin');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

CREATE TABLE IF NOT EXISTS user_roles (
  user_id    TEXT PRIMARY KEY,
  email      TEXT,
  name       TEXT,
  role       user_role NOT NULL DEFAULT 'user',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
