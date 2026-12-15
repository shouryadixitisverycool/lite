-- Accounts, device tokens and server invite codes. Only adds tables, so the
-- previous release (which uses none of them) keeps working.

CREATE TABLE users (
  id            uuid PRIMARY KEY,                  -- UUIDv7, made by the server
  -- Lowercase [a-z0-9_], 3 to 32 characters. Checked in Go; the CHECK keeps
  -- a mixed-case duplicate from ever getting past the unique constraint.
  username      text NOT NULL UNIQUE CHECK (username = lower(username)),
  password_hash text NOT NULL,                     -- argon2id, PHC string format
  created_at    timestamptz NOT NULL DEFAULT now()
);

-- One row per signed-in app install. Revoking a device deletes its row.
CREATE TABLE devices (
  id           uuid PRIMARY KEY,                   -- UUIDv7, made by the server
  user_id      uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  token_hash   bytea NOT NULL UNIQUE,              -- sha256 of the bearer token
  name         text NOT NULL,
  platform     text NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX devices_user ON devices (user_id);

-- Codes that let someone create an account. Friend invites are a different
-- thing and belong to the sync protocol.
CREATE TABLE server_invites (
  code_hash  bytea PRIMARY KEY,                    -- sha256 of the normalized code
  created_by uuid REFERENCES users (id) ON DELETE SET NULL, -- NULL: made with the admin CLI
  -- Revoking this device deletes its unused codes. That happens in Go, before
  -- the device row goes, so used codes keep their history.
  created_device_id uuid REFERENCES devices (id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  used_by    uuid UNIQUE REFERENCES users (id) ON DELETE SET NULL,
  used_at    timestamptz
);
CREATE INDEX server_invites_created_by ON server_invites (created_by, created_at);
CREATE INDEX server_invites_created_device ON server_invites (created_device_id) WHERE used_at IS NULL;
