-- 003: news, events and documents submitted by any signed-in user, held until an approver reviews them.
CREATE TABLE content_submissions (
  id INTEGER PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('news','event','document')),
  submitted_by INTEGER NOT NULL REFERENCES users(id),
  org_unit_id INTEGER NOT NULL REFERENCES org_units(id),   -- audience once approved (submitter's branch)
  title TEXT NOT NULL,
  body TEXT,                                               -- news text, event or document description
  category TEXT,                                           -- news category
  location TEXT,
  starts_at TEXT,
  ends_at TEXT,
  capacity INTEGER,
  document_category_id INTEGER REFERENCES document_categories(id),
  attachment_id INTEGER REFERENCES attachments(id),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected')),
  reviewed_by INTEGER REFERENCES users(id),
  reviewed_at TEXT,
  review_note TEXT,
  published_id INTEGER,                                    -- id of the announcement, event or document created on approval
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE INDEX idx_submissions_status ON content_submissions(status, org_unit_id);
CREATE INDEX idx_submissions_user ON content_submissions(submitted_by);
