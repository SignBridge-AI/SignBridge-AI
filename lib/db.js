import { neon } from "@neondatabase/serverless";

let schemaPromise = null;

/** Returns a Neon serverless SQL client, throwing if DATABASE_URL is missing. */
export function getSql() {
  const url = process.env.DATABASE_URL;
  if (!url) {
    throw new Error("Server misconfigured: DATABASE_URL is not set");
  }
  return neon(url);
}

/** Ensures the custom_gestures table and indexes exist (runs once per cold start). */
export async function ensureSchema() {
  if (!schemaPromise) {
    const sql = getSql();
    schemaPromise = (async () => {
      await sql`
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
        )
      `;
      await sql`
        CREATE INDEX IF NOT EXISTS idx_custom_gestures_public_approved
        ON custom_gestures (created_at DESC)
        WHERE visibility = 'public' AND status = 'approved'
      `;
      await sql`
        CREATE INDEX IF NOT EXISTS idx_custom_gestures_user
        ON custom_gestures (user_id, created_at DESC)
      `;
      await sql`
        DO $$ BEGIN
          CREATE TYPE user_role AS ENUM ('user', 'admin');
        EXCEPTION WHEN duplicate_object THEN NULL;
        END $$
      `;
      await sql`
        CREATE TABLE IF NOT EXISTS user_roles (
          user_id    TEXT PRIMARY KEY,
          email      TEXT,
          name       TEXT,
          role       user_role NOT NULL DEFAULT 'user',
          updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
        )
      `;
      await sql`ALTER TABLE user_roles ADD COLUMN IF NOT EXISTS email TEXT`;
      await sql`ALTER TABLE user_roles ADD COLUMN IF NOT EXISTS name TEXT`;
      await sql`
        DO $$ BEGIN
          IF EXISTS (
            SELECT 1 FROM information_schema.columns
            WHERE table_schema = 'public' AND table_name = 'user_roles'
              AND column_name = 'role' AND udt_name <> 'user_role'
          ) THEN
            ALTER TABLE user_roles DROP CONSTRAINT IF EXISTS user_roles_role_check;
            ALTER TABLE user_roles ALTER COLUMN role DROP DEFAULT;
            ALTER TABLE user_roles
              ALTER COLUMN role TYPE user_role
              USING (CASE WHEN lower(role) = 'admin' THEN 'admin'::user_role ELSE 'user'::user_role END);
            ALTER TABLE user_roles ALTER COLUMN role SET DEFAULT 'user';
          END IF;
        END $$
      `;
      await sql`
        INSERT INTO user_roles (user_id, email, name, role)
        SELECT
          id::text,
          email,
          name,
          CASE WHEN lower(coalesce(role, '')) = 'admin' THEN 'admin'::user_role ELSE 'user'::user_role END
        FROM neon_auth."user"
        ON CONFLICT (user_id) DO UPDATE
          SET email = COALESCE(EXCLUDED.email, user_roles.email),
              name = COALESCE(EXCLUDED.name, user_roles.name)
      `.catch(() => {});
    })().catch((err) => {
      schemaPromise = null;
      throw err;
    });
  }
  return schemaPromise;
}
