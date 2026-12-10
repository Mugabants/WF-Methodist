-- 004: content that can be read without signing in, and event sign-up without an account.
ALTER TABLE announcements ADD COLUMN is_public INTEGER NOT NULL DEFAULT 0 CHECK (is_public IN (0,1));
ALTER TABLE events ADD COLUMN is_public INTEGER NOT NULL DEFAULT 0 CHECK (is_public IN (0,1));
ALTER TABLE documents ADD COLUMN is_public INTEGER NOT NULL DEFAULT 0 CHECK (is_public IN (0,1));

-- People who signed up for a public event without signing in. member_id is set when the email or phone
-- matches a member record, so leaders can see who is a member.
CREATE TABLE event_guests (
  id INTEGER PRIMARY KEY,
  event_id INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  member_id INTEGER REFERENCES members(id) ON DELETE SET NULL,
  full_name TEXT NOT NULL,
  email TEXT,
  phone TEXT,
  status TEXT NOT NULL DEFAULT 'registered' CHECK (status IN ('registered','cancelled')),
  cancel_token_hash TEXT NOT NULL UNIQUE,     -- sha256 of the token given once to the guest
  checked_in_at TEXT,
  checked_in_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL,
  CHECK (email IS NOT NULL OR phone IS NOT NULL)
);
CREATE INDEX idx_event_guests_event ON event_guests(event_id, status);
