-- Push notifications. Only adds tables, so the previous release keeps working.

-- Where to reach a signed-in device. Signing out or revoking a device deletes
-- its devices row, which deletes the token with it.
CREATE TABLE push_tokens (
  device_id  uuid PRIMARY KEY REFERENCES devices (id) ON DELETE CASCADE,
  token      text NOT NULL UNIQUE,
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- Categories a user turned off. No row means on, so a new category starts on
-- and needs no migration.
CREATE TABLE push_muted (
  user_id  uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  category text NOT NULL,
  PRIMARY KEY (user_id, category)
);

-- One row per alert, pending until done_at is set. Finished rows stay for a
-- while: the unique key is what keeps one workout from alerting twice.
CREATE TABLE push_events (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind        text NOT NULL,
  actor_id    uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  workout_id  uuid NOT NULL,
  -- What the alert is about. The workout itself for every kind so far. An alert
  -- that can repeat within a workout, like a comment, uses its own row's ID.
  subject_id  uuid NOT NULL,
  occurred_at timestamptz NOT NULL,
  due_at      timestamptz NOT NULL,               -- held until then, so it can be grouped or dropped
  expires_at  timestamptz NOT NULL,               -- never sent after this
  with_pr     boolean NOT NULL DEFAULT false,     -- a friendFinished that took over a pending friendPr
  attempts    integer NOT NULL DEFAULT 0,
  created_at  timestamptz NOT NULL DEFAULT now(),
  done_at     timestamptz,
  UNIQUE (kind, actor_id, subject_id)
);
CREATE INDEX push_events_pending ON push_events (due_at) WHERE done_at IS NULL;
CREATE INDEX push_events_created ON push_events (created_at);

-- Devices already dealt with, so a retry doesn't alert the others again.
CREATE TABLE push_sent (
  event_id  uuid NOT NULL REFERENCES push_events (id) ON DELETE CASCADE,
  device_id uuid NOT NULL,
  PRIMARY KEY (event_id, device_id)
);
