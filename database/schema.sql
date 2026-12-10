-- WFMUCW Management System: schema (SQLite dialect; see docs/DATABASE_DESIGN.md)
-- Timestamps are written by the application in the organisation timezone.

CREATE TABLE org_unit_types (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  level_rank INTEGER NOT NULL UNIQUE,
  is_active INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE org_units (
  id INTEGER PRIMARY KEY,
  type_id INTEGER NOT NULL REFERENCES org_unit_types(id),
  parent_id INTEGER REFERENCES org_units(id),
  name TEXT NOT NULL,
  code TEXT NOT NULL UNIQUE,
  path TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','inactive')),
  email TEXT, phone TEXT, address TEXT,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE INDEX idx_org_units_parent ON org_units(parent_id);
CREATE INDEX idx_org_units_path ON org_units(path);

CREATE TABLE users (
  id INTEGER PRIMARY KEY,
  email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  phone TEXT,
  password_hash TEXT NOT NULL,
  full_name TEXT NOT NULL,
  is_active INTEGER NOT NULL DEFAULT 1,
  must_change_password INTEGER NOT NULL DEFAULT 0,
  last_login_at TEXT,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);

CREATE TABLE roles (
  id INTEGER PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  description TEXT,
  is_system INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE permissions (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  description TEXT
);
CREATE TABLE permission_role (
  role_id INTEGER NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
  permission_id INTEGER NOT NULL REFERENCES permissions(id) ON DELETE CASCADE,
  PRIMARY KEY (role_id, permission_id)
);
CREATE TABLE role_assignments (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role_id INTEGER NOT NULL REFERENCES roles(id),
  org_unit_id INTEGER NOT NULL REFERENCES org_units(id),
  created_at TEXT NOT NULL,
  UNIQUE (user_id, role_id, org_unit_id)
);
CREATE INDEX idx_role_assignments_user ON role_assignments(user_id);

CREATE TABLE api_tokens (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  client TEXT NOT NULL DEFAULT 'web',
  device_name TEXT,
  ip TEXT,
  created_at TEXT NOT NULL,
  last_used_at TEXT,
  expires_at TEXT NOT NULL,
  revoked_at TEXT
);
CREATE INDEX idx_api_tokens_user ON api_tokens(user_id);

CREATE TABLE device_tokens (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token TEXT NOT NULL UNIQUE,
  platform TEXT NOT NULL DEFAULT 'web',
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);

CREATE TABLE password_resets (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  expires_at TEXT NOT NULL,
  used_at TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE rate_limits (bucket TEXT PRIMARY KEY, window_start INTEGER NOT NULL, hits INTEGER NOT NULL);
CREATE TABLE sequences (name TEXT PRIMARY KEY, value INTEGER NOT NULL);

CREATE TABLE attachments (
  id INTEGER PRIMARY KEY,
  owner_type TEXT NOT NULL,
  owner_id INTEGER,
  disk_name TEXT NOT NULL UNIQUE,
  original_name TEXT NOT NULL,
  mime TEXT NOT NULL,
  size INTEGER NOT NULL,
  sha256 TEXT NOT NULL,
  uploaded_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL
);
CREATE INDEX idx_attachments_owner ON attachments(owner_type, owner_id);

CREATE TABLE members (
  id INTEGER PRIMARY KEY,
  user_id INTEGER UNIQUE REFERENCES users(id) ON DELETE SET NULL,
  org_unit_id INTEGER NOT NULL REFERENCES org_units(id),
  membership_number TEXT NOT NULL UNIQUE,
  first_name TEXT NOT NULL,
  last_name TEXT NOT NULL,
  dob TEXT,
  email TEXT,
  phone TEXT,
  address TEXT,
  photo_attachment_id INTEGER REFERENCES attachments(id) ON DELETE SET NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','active','inactive','suspended','deceased')),
  joined_on TEXT,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE INDEX idx_members_unit_status ON members(org_unit_id, status);
CREATE INDEX idx_members_name ON members(last_name, first_name);
CREATE INDEX idx_members_email ON members(email);

CREATE TABLE membership_cards (
  id INTEGER PRIMARY KEY,
  member_id INTEGER NOT NULL REFERENCES members(id) ON DELETE CASCADE,
  verify_token TEXT NOT NULL UNIQUE,
  issued_at TEXT NOT NULL,
  revoked_at TEXT
);
CREATE UNIQUE INDEX idx_cards_active ON membership_cards(member_id) WHERE revoked_at IS NULL;

CREATE TABLE announcements (
  id INTEGER PRIMARY KEY,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'general',
  priority TEXT NOT NULL DEFAULT 'normal' CHECK (priority IN ('normal','urgent')),
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','scheduled','published','archived')),
  author_id INTEGER NOT NULL REFERENCES users(id),
  owner_unit_id INTEGER NOT NULL REFERENCES org_units(id),
  publish_at TEXT,
  published_at TEXT,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE INDEX idx_announcements_status ON announcements(status, publish_at);
CREATE TABLE announcement_targets (
  announcement_id INTEGER NOT NULL REFERENCES announcements(id) ON DELETE CASCADE,
  org_unit_id INTEGER NOT NULL REFERENCES org_units(id),
  PRIMARY KEY (announcement_id, org_unit_id)
);
CREATE TABLE announcement_recipients (
  announcement_id INTEGER NOT NULL REFERENCES announcements(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  delivered_at TEXT NOT NULL,
  read_at TEXT,
  PRIMARY KEY (announcement_id, user_id)
);

CREATE TABLE notifications (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  type TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT,
  data_json TEXT,
  read_at TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_notifications_user ON notifications(user_id, read_at);

CREATE TABLE events (
  id INTEGER PRIMARY KEY,
  title TEXT NOT NULL,
  description TEXT,
  location TEXT,
  starts_at TEXT NOT NULL,
  ends_at TEXT NOT NULL,
  capacity INTEGER,
  status TEXT NOT NULL DEFAULT 'published' CHECK (status IN ('draft','published','cancelled')),
  owner_unit_id INTEGER NOT NULL REFERENCES org_units(id),
  created_by INTEGER NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  CHECK (ends_at >= starts_at)
);
CREATE INDEX idx_events_start ON events(starts_at);
CREATE TABLE event_targets (
  event_id INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  org_unit_id INTEGER NOT NULL REFERENCES org_units(id),
  PRIMARY KEY (event_id, org_unit_id)
);
CREATE TABLE event_registrations (
  id INTEGER PRIMARY KEY,
  event_id INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  member_id INTEGER NOT NULL REFERENCES members(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'registered' CHECK (status IN ('registered','cancelled')),
  reminded_at TEXT,
  created_at TEXT NOT NULL,
  UNIQUE (event_id, member_id)
);
CREATE TABLE attendance (
  registration_id INTEGER PRIMARY KEY REFERENCES event_registrations(id) ON DELETE CASCADE,
  checked_in_at TEXT NOT NULL,
  checked_in_by INTEGER REFERENCES users(id)
);

CREATE TABLE financial_categories (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  direction TEXT NOT NULL CHECK (direction IN ('income','expense')),
  is_active INTEGER NOT NULL DEFAULT 1,
  UNIQUE (name, direction)
);

CREATE TABLE contribution_obligations (
  id INTEGER PRIMARY KEY,
  org_unit_id INTEGER NOT NULL REFERENCES org_units(id),
  member_id INTEGER REFERENCES members(id),
  description TEXT NOT NULL,
  due_on TEXT NOT NULL,
  amount_minor INTEGER NOT NULL CHECK (amount_minor > 0),
  created_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL
);
CREATE INDEX idx_obligations_unit ON contribution_obligations(org_unit_id, due_on);

-- Ledger: rows are never deleted; once approved/rejected they never change.
-- A reversal row cancels an entry (counted as negative). Corrections = reversal + replacement entry.
CREATE TABLE financial_transactions (
  id INTEGER PRIMARY KEY,
  org_unit_id INTEGER NOT NULL REFERENCES org_units(id),
  org_unit_path TEXT NOT NULL,
  category_id INTEGER NOT NULL REFERENCES financial_categories(id),
  direction TEXT NOT NULL CHECK (direction IN ('income','expense')),
  kind TEXT NOT NULL DEFAULT 'entry' CHECK (kind IN ('entry','reversal')),
  amount_minor INTEGER NOT NULL CHECK (amount_minor > 0),
  currency TEXT NOT NULL,
  occurred_on TEXT NOT NULL,
  payment_method TEXT NOT NULL CHECK (payment_method IN ('cash','bank_deposit','mobile_money','cheque','other')),
  reference TEXT,
  description TEXT,
  member_id INTEGER REFERENCES members(id),
  obligation_id INTEGER REFERENCES contribution_obligations(id),
  corrects_id INTEGER REFERENCES financial_transactions(id),
  replaces_id INTEGER REFERENCES financial_transactions(id),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected')),
  created_by INTEGER NOT NULL REFERENCES users(id),
  decided_by INTEGER REFERENCES users(id),
  decided_at TEXT,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  CHECK (kind = 'entry' OR corrects_id IS NOT NULL)
);
CREATE INDEX idx_fin_unit_date ON financial_transactions(org_unit_id, occurred_on);
CREATE INDEX idx_fin_status ON financial_transactions(status);
CREATE INDEX idx_fin_path ON financial_transactions(org_unit_path);
CREATE UNIQUE INDEX idx_fin_reference ON financial_transactions(org_unit_id, reference) WHERE reference IS NOT NULL AND kind = 'entry' AND status <> 'rejected';
CREATE UNIQUE INDEX idx_fin_one_open_reversal ON financial_transactions(corrects_id) WHERE kind = 'reversal' AND status IN ('pending','approved');

CREATE TABLE financial_approvals (
  id INTEGER PRIMARY KEY,
  transaction_id INTEGER NOT NULL REFERENCES financial_transactions(id),
  reviewer_id INTEGER NOT NULL REFERENCES users(id),
  decision TEXT NOT NULL CHECK (decision IN ('approved','rejected')),
  comment TEXT,
  decided_at TEXT NOT NULL
);

CREATE TRIGGER trg_fin_no_delete BEFORE DELETE ON financial_transactions
BEGIN SELECT RAISE(ABORT, 'Financial records cannot be deleted'); END;

CREATE TRIGGER trg_fin_immutable BEFORE UPDATE ON financial_transactions
WHEN OLD.status <> 'pending'
BEGIN SELECT RAISE(ABORT, 'Decided financial records are immutable'); END;

CREATE TRIGGER trg_fin_core_fields BEFORE UPDATE ON financial_transactions
WHEN NEW.amount_minor <> OLD.amount_minor OR NEW.direction <> OLD.direction OR NEW.org_unit_id <> OLD.org_unit_id
  OR NEW.occurred_on <> OLD.occurred_on OR NEW.category_id <> OLD.category_id OR NEW.kind <> OLD.kind
  OR NEW.created_by <> OLD.created_by OR NEW.currency <> OLD.currency
BEGIN SELECT RAISE(ABORT, 'Financial record amounts and attribution cannot be edited; use a correction'); END;

CREATE TRIGGER trg_fin_approvals_immutable BEFORE UPDATE ON financial_approvals
BEGIN SELECT RAISE(ABORT, 'Approvals are immutable'); END;
CREATE TRIGGER trg_fin_approvals_nodelete BEFORE DELETE ON financial_approvals
BEGIN SELECT RAISE(ABORT, 'Approvals cannot be deleted'); END;

CREATE TABLE financial_summaries (
  id INTEGER PRIMARY KEY,
  org_unit_id INTEGER NOT NULL REFERENCES org_units(id),
  title TEXT NOT NULL,
  period_start TEXT NOT NULL,
  period_end TEXT NOT NULL,
  totals_json TEXT NOT NULL,
  currency TEXT NOT NULL,
  published_by INTEGER NOT NULL REFERENCES users(id),
  published_at TEXT NOT NULL,
  unpublished_at TEXT
);

CREATE TABLE document_categories (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  sort_order INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE documents (
  id INTEGER PRIMARY KEY,
  title TEXT NOT NULL,
  description TEXT,
  category_id INTEGER NOT NULL REFERENCES document_categories(id),
  org_unit_id INTEGER NOT NULL REFERENCES org_units(id),
  attachment_id INTEGER NOT NULL REFERENCES attachments(id),
  uploaded_by INTEGER NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);

CREATE TABLE org_info (
  page_key TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  body TEXT NOT NULL DEFAULT '',
  updated_by INTEGER REFERENCES users(id),
  updated_at TEXT NOT NULL
);

CREATE TABLE audit_logs (
  id INTEGER PRIMARY KEY,
  actor_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  action TEXT NOT NULL,
  entity_type TEXT NOT NULL,
  entity_id INTEGER,
  before_json TEXT,
  after_json TEXT,
  ip TEXT,
  user_agent TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX idx_audit_entity ON audit_logs(entity_type, entity_id);
CREATE INDEX idx_audit_created ON audit_logs(created_at);
CREATE TRIGGER trg_audit_no_update BEFORE UPDATE ON audit_logs
BEGIN SELECT RAISE(ABORT, 'Audit log is append-only'); END;
CREATE TRIGGER trg_audit_no_delete BEFORE DELETE ON audit_logs
BEGIN SELECT RAISE(ABORT, 'Audit log is append-only'); END;
