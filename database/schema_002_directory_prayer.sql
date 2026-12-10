-- 002: member directory (opt-in) and prayer requests.
-- File name sorts after schema.sql so it runs after the base schema on fresh installs.

ALTER TABLE members ADD COLUMN directory_opt_in INTEGER NOT NULL DEFAULT 0;
ALTER TABLE members ADD COLUMN directory_show_phone INTEGER NOT NULL DEFAULT 0;
ALTER TABLE members ADD COLUMN directory_show_email INTEGER NOT NULL DEFAULT 0;
CREATE INDEX idx_members_directory ON members(org_unit_id, directory_opt_in, status);

CREATE TABLE prayer_requests (
  id INTEGER PRIMARY KEY,
  member_id INTEGER NOT NULL REFERENCES members(id) ON DELETE CASCADE,
  org_unit_id INTEGER NOT NULL REFERENCES org_units(id),
  body TEXT NOT NULL,
  is_anonymous INTEGER NOT NULL DEFAULT 0,
  -- branch: shared on the branch prayer wall after approval; leaders: seen only by moderators
  visibility TEXT NOT NULL DEFAULT 'branch' CHECK (visibility IN ('branch','leaders')),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','hidden')),
  moderated_by INTEGER REFERENCES users(id),
  moderated_at TEXT,
  moderation_note TEXT,
  answered_at TEXT,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE INDEX idx_prayers_unit_status ON prayer_requests(org_unit_id, status, visibility);
CREATE INDEX idx_prayers_member ON prayer_requests(member_id);

CREATE TABLE prayer_support (
  prayer_id INTEGER NOT NULL REFERENCES prayer_requests(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  PRIMARY KEY (prayer_id, user_id)
);
