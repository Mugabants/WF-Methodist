# Database design

SQLite 3 in WAL mode with foreign keys enforced (`PRAGMA foreign_keys = ON`). Business rules that must never be bypassed (financial immutability, append-only audit) are enforced by **triggers** as well as application code.

Conventions:
- `id INTEGER PRIMARY KEY` everywhere. Timestamps are `TEXT` in `YYYY-MM-DD HH:MM:SS`, in the server time zone (`APP_TIMEZONE`). `Db::insert/update` fill in `created_at`/`updated_at`.
- Money is stored as `amount_minor INTEGER` (cents) plus a `currency` code.
- Secrets are stored as SHA-256 hashes only (API tokens, password-reset tokens). Passwords use Argon2id where available, bcrypt otherwise.
- Status columns are constrained with `CHECK (... IN (...))`.

## Migrations

`php bin/console.php migrate` applies every `database/*.sql` file not yet listed in the `migrations` table, in file-name order, then (re)seeds system data idempotently: unit levels, permissions, default roles, finance and document categories, and the information pages.

| File | Contents |
|---|---|
| `schema.sql` | Base schema |
| `schema_002_directory_prayer.sql` | Directory opt-in columns on `members`; `prayer_requests`, `prayer_support` |
| `schema_004_public_access.sql` | `is_public` on `announcements`, `events`, `documents`; `event_guests` |
| `schema_003_submissions.sql` | `content_submissions` (news, events and documents waiting for approval) |

New migrations must be named so they sort **after** `schema.sql` (for example `schema_003_*.sql`). A file starting with a digit would run before the base schema on a fresh install.

## Entity overview

```
org_unit_types ─< org_units (self-referencing tree, materialised path "/1/4/9/")
                     │
users ─< role_assignments >─ roles ─< permission_role >─ permissions
  │            └─ org_unit_id (scope: this unit and below)
  ├─ api_tokens, device_tokens, password_resets, notifications
  └─1 members ─< membership_cards
         │  └─ org_unit_id (home branch)
         ├─< event_registrations >─ events ─< event_targets >─ org_units
         ├─< attendance
         ├─< prayer_requests ─< prayer_support >─ users
         └─< financial_transactions (optional member link)

announcements ─< announcement_targets >─ org_units
      └─< announcement_recipients >─ users   (materialised on publish: delivery + read tracking)

financial_categories ─< financial_transactions ─< financial_approvals
contribution_obligations ─< financial_transactions (payments against an obligation)
financial_summaries (published totals snapshot, JSON)

document_categories ─< documents ─ attachments
attachments (polymorphic owner: member_photo, announcement, finance_proof, document)
org_info (editable "About" pages) · audit_logs (append-only) · rate_limits · sequences
```

## Integrity rules enforced in the database

| Trigger | Rule |
|---|---|
| `trg_fin_no_delete` | Financial transactions can never be deleted |
| `trg_fin_immutable` | Once a transaction is approved or rejected, it cannot be updated |
| `trg_fin_core_fields` | Amount, direction, unit, date, category, kind, creator and currency can never change, even while pending (use a correction) |
| `trg_fin_approvals_immutable` / `_nodelete` | Approval decisions are permanent |
| `trg_audit_no_update` / `_no_delete` | The audit log is append-only |

The API maps these violations to HTTP 409.

## Privacy notes

- **Directory.** `members.directory_opt_in`, `directory_show_phone` and `directory_show_email` all default to `0`. Opting out clears both sharing flags.
- **Prayer requests.** `is_anonymous` hides the author only from other members. Moderators always see the author. Withdrawing a request deletes it (and its `prayer_support` rows, by cascade).
- **Card verification.** The public endpoint exposes only first name, surname initial, branch and status.
- **Financial summaries.** `totals_json` holds category totals only, with no member, reference or payment-method data.

## Table reference

Generated from a migrated database.

#### `migrations`

| Column | Type | Notes |
|---|---|---|
| name | TEXT | PK |
| applied_at | TEXT | required |

#### `org_unit_types`

| Column | Type | Notes |
|---|---|---|
| id | INTEGER | PK |
| name | TEXT | required |
| level_rank | INTEGER | required |
| is_active | INTEGER | required, default 1 |

#### `org_units`

| Column | Type | Notes |
|---|---|---|
| id | INTEGER | PK |
| type_id | INTEGER | required, → org_unit_types |
| parent_id | INTEGER | → org_units |
| name | TEXT | required |
| code | TEXT | required |
| path | TEXT | required, default '' |
| status | TEXT | required, default 'active' |
| email | TEXT |  |
| phone | TEXT |  |
| address | TEXT |  |
| created_at | TEXT | required |
| updated_at | TEXT | required |

#### `users`

| Column | Type | Notes |
|---|---|---|
| id | INTEGER | PK |
| email | TEXT | required |
| phone | TEXT |  |
| password_hash | TEXT | required |
| full_name | TEXT | required |
| is_active | INTEGER | required, default 1 |
| must_change_password | INTEGER | required, default 0 |
| last_login_at | TEXT |  |
| created_at | TEXT | required |
| updated_at | TEXT | required |

#### `roles`

| Column | Type | Notes |
|---|---|---|
| id | INTEGER | PK |
| slug | TEXT | required |
| name | TEXT | required |
| description | TEXT |  |
| is_system | INTEGER | required, default 1 |

#### `permissions`

| Column | Type | Notes |
|---|---|---|
| id | INTEGER | PK |
| name | TEXT | required |
| description | TEXT |  |

#### `permission_role`

| Column | Type | Notes |
|---|---|---|
| role_id | INTEGER | PK, → roles |
| permission_id | INTEGER | PK, → permissions |

#### `role_assignments`

| Column | Type | Notes |
|---|---|---|
| id | INTEGER | PK |
| user_id | INTEGER | required, → users |
| role_id | INTEGER | required, → roles |
| org_unit_id | INTEGER | required, → org_units |
| created_at | TEXT | required |

#### `api_tokens`

| Column | Type | Notes |
|---|---|---|
| id | INTEGER | PK |
| user_id | INTEGER | required, → users |
| token_hash | TEXT | required |
| client | TEXT | required, default 'web' |
| device_name | TEXT |  |
| ip | TEXT |  |
| created_at | TEXT | required |
| last_used_at | TEXT |  |
| expires_at | TEXT | required |
| revoked_at | TEXT |  |

#### `device_tokens`

| Column | Type | Notes |
|---|---|---|
| id | INTEGER | PK |
| user_id | INTEGER | required, → users |
| token | TEXT | required |
| platform | TEXT | required, default 'web' |
| created_at | TEXT | required |
| updated_at | TEXT | required |

#### `password_resets`

| Column | Type | Notes |
|---|---|---|
| id | INTEGER | PK |
| user_id | INTEGER | required, → users |
| token_hash | TEXT | required |
| expires_at | TEXT | required |
| used_at | TEXT |  |
| created_at | TEXT | required |

#### `rate_limits`

| Column | Type | Notes |
|---|---|---|
| bucket | TEXT | PK |
| window_start | INTEGER | required |
| hits | INTEGER | required |

#### `sequences`

| Column | Type | Notes |
|---|---|---|
| name | TEXT | PK |
| value | INTEGER | required |

#### `attachments`

| Column | Type | Notes |
|---|---|---|
| id | INTEGER | PK |
| owner_type | TEXT | required |
| owner_id | INTEGER |  |
| disk_name | TEXT | required |
| original_name | TEXT | required |
| mime | TEXT | required |
| size | INTEGER | required |
| sha256 | TEXT | required |
| uploaded_by | INTEGER | → users |
| created_at | TEXT | required |

#### `members`

| Column | Type | Notes |
|---|---|---|
| id | INTEGER | PK |
| user_id | INTEGER | → users |
| org_unit_id | INTEGER | required, → org_units |
| membership_number | TEXT | required |
| first_name | TEXT | required |
| last_name | TEXT | required |
| dob | TEXT |  |
| email | TEXT |  |
| phone | TEXT |  |
| address | TEXT |  |
| photo_attachment_id | INTEGER | → attachments |
| status | TEXT | required, default 'pending' |
| joined_on | TEXT |  |
| created_at | TEXT | required |
| updated_at | TEXT | required |
| directory_opt_in | INTEGER | required, default 0 |
| directory_show_phone | INTEGER | required, default 0 |
| directory_show_email | INTEGER | required, default 0 |

#### `membership_cards`

| Column | Type | Notes |
|---|---|---|
| id | INTEGER | PK |
| member_id | INTEGER | required, → members |
| verify_token | TEXT | required |
| issued_at | TEXT | required |
| revoked_at | TEXT |  |

#### `announcements`

| Column | Type | Notes |
|---|---|---|
| id | INTEGER | PK |
| title | TEXT | required |
| body | TEXT | required |
| category | TEXT | required, default 'general' |
| priority | TEXT | required, default 'normal' |
| status | TEXT | required, default 'draft' |
| author_id | INTEGER | required, → users |
| owner_unit_id | INTEGER | required, → org_units |
| publish_at | TEXT |  |
| published_at | TEXT |  |
| created_at | TEXT | required |
| updated_at | TEXT | required |

#### `announcement_targets`

| Column | Type | Notes |
|---|---|---|
| announcement_id | INTEGER | PK, → announcements |
| org_unit_id | INTEGER | PK, → org_units |

#### `announcement_recipients`

| Column | Type | Notes |
|---|---|---|
| announcement_id | INTEGER | PK, → announcements |
| user_id | INTEGER | PK, → users |
| delivered_at | TEXT | required |
| read_at | TEXT |  |

#### `notifications`

| Column | Type | Notes |
|---|---|---|
| id | INTEGER | PK |
| user_id | INTEGER | required, → users |
| type | TEXT | required |
| title | TEXT | required |
| body | TEXT |  |
| data_json | TEXT |  |
| read_at | TEXT |  |
| created_at | TEXT | required |

#### `events`

| Column | Type | Notes |
|---|---|---|
| id | INTEGER | PK |
| title | TEXT | required |
| description | TEXT |  |
| location | TEXT |  |
| starts_at | TEXT | required |
| ends_at | TEXT | required |
| capacity | INTEGER |  |
| status | TEXT | required, default 'published' |
| owner_unit_id | INTEGER | required, → org_units |
| created_by | INTEGER | required, → users |
| created_at | TEXT | required |
| updated_at | TEXT | required |

#### `event_targets`

| Column | Type | Notes |
|---|---|---|
| event_id | INTEGER | PK, → events |
| org_unit_id | INTEGER | PK, → org_units |

#### `event_registrations`

| Column | Type | Notes |
|---|---|---|
| id | INTEGER | PK |
| event_id | INTEGER | required, → events |
| member_id | INTEGER | required, → members |
| status | TEXT | required, default 'registered' |
| reminded_at | TEXT |  |
| created_at | TEXT | required |

#### `attendance`

| Column | Type | Notes |
|---|---|---|
| registration_id | INTEGER | PK, → event_registrations |
| checked_in_at | TEXT | required |
| checked_in_by | INTEGER | → users |

#### `financial_categories`

| Column | Type | Notes |
|---|---|---|
| id | INTEGER | PK |
| name | TEXT | required |
| direction | TEXT | required |
| is_active | INTEGER | required, default 1 |

#### `contribution_obligations`

| Column | Type | Notes |
|---|---|---|
| id | INTEGER | PK |
| org_unit_id | INTEGER | required, → org_units |
| member_id | INTEGER | → members |
| description | TEXT | required |
| due_on | TEXT | required |
| amount_minor | INTEGER | required |
| created_by | INTEGER | → users |
| created_at | TEXT | required |

#### `financial_transactions`

| Column | Type | Notes |
|---|---|---|
| id | INTEGER | PK |
| org_unit_id | INTEGER | required, → org_units |
| org_unit_path | TEXT | required |
| category_id | INTEGER | required, → financial_categories |
| direction | TEXT | required |
| kind | TEXT | required, default 'entry' |
| amount_minor | INTEGER | required |
| currency | TEXT | required |
| occurred_on | TEXT | required |
| payment_method | TEXT | required |
| reference | TEXT |  |
| description | TEXT |  |
| member_id | INTEGER | → members |
| obligation_id | INTEGER | → contribution_obligations |
| corrects_id | INTEGER | → financial_transactions |
| replaces_id | INTEGER | → financial_transactions |
| status | TEXT | required, default 'pending' |
| created_by | INTEGER | required, → users |
| decided_by | INTEGER | → users |
| decided_at | TEXT |  |
| created_at | TEXT | required |
| updated_at | TEXT | required |

#### `financial_approvals`

| Column | Type | Notes |
|---|---|---|
| id | INTEGER | PK |
| transaction_id | INTEGER | required, → financial_transactions |
| reviewer_id | INTEGER | required, → users |
| decision | TEXT | required |
| comment | TEXT |  |
| decided_at | TEXT | required |

#### `financial_summaries`

| Column | Type | Notes |
|---|---|---|
| id | INTEGER | PK |
| org_unit_id | INTEGER | required, → org_units |
| title | TEXT | required |
| period_start | TEXT | required |
| period_end | TEXT | required |
| totals_json | TEXT | required |
| currency | TEXT | required |
| published_by | INTEGER | required, → users |
| published_at | TEXT | required |
| unpublished_at | TEXT |  |

#### `document_categories`

| Column | Type | Notes |
|---|---|---|
| id | INTEGER | PK |
| name | TEXT | required |
| sort_order | INTEGER | required, default 0 |

#### `documents`

| Column | Type | Notes |
|---|---|---|
| id | INTEGER | PK |
| title | TEXT | required |
| description | TEXT |  |
| category_id | INTEGER | required, → document_categories |
| org_unit_id | INTEGER | required, → org_units |
| attachment_id | INTEGER | required, → attachments |
| uploaded_by | INTEGER | required, → users |
| created_at | TEXT | required |
| updated_at | TEXT | required |

#### `org_info`

| Column | Type | Notes |
|---|---|---|
| page_key | TEXT | PK |
| title | TEXT | required |
| body | TEXT | required, default '' |
| updated_by | INTEGER | → users |
| updated_at | TEXT | required |

#### `audit_logs`

| Column | Type | Notes |
|---|---|---|
| id | INTEGER | PK |
| actor_id | INTEGER | → users |
| action | TEXT | required |
| entity_type | TEXT | required |
| entity_id | INTEGER |  |
| before_json | TEXT |  |
| after_json | TEXT |  |
| ip | TEXT |  |
| user_agent | TEXT |  |
| created_at | TEXT | required |

#### `prayer_requests`

| Column | Type | Notes |
|---|---|---|
| id | INTEGER | PK |
| member_id | INTEGER | required, → members |
| org_unit_id | INTEGER | required, → org_units |
| body | TEXT | required |
| is_anonymous | INTEGER | required, default 0 |
| visibility | TEXT | required, default 'branch' |
| status | TEXT | required, default 'pending' |
| moderated_by | INTEGER | → users |
| moderated_at | TEXT |  |
| moderation_note | TEXT |  |
| answered_at | TEXT |  |
| created_at | TEXT | required |
| updated_at | TEXT | required |

#### `prayer_support`

| Column | Type | Notes |
|---|---|---|
| prayer_id | INTEGER | PK, → prayer_requests |
| user_id | INTEGER | PK, → users |
| created_at | TEXT | required |

#### `content_submissions`

News, events and documents proposed by any signed-in user. Nothing here is shown to other members. On approval the server creates the real `announcements`, `events` or `documents` row for the submitter's unit and stores its id in `published_id`.

| Column | Type | Notes |
|---|---|---|
| id | INTEGER | PK |
| kind | TEXT | `news`, `event` or `document` |
| submitted_by | INTEGER | → users |
| org_unit_id | INTEGER | → org_units; the submitter's branch, which becomes the audience |
| title | TEXT | required |
| body | TEXT | news text or description |
| category | TEXT | news category |
| location, starts_at, ends_at, capacity | | events only |
| document_category_id | INTEGER | → document_categories; documents only |
| attachment_id | INTEGER | → attachments (`owner_type = 'submission'` until approved, then `'document'`) |
| status | TEXT | `pending`, `approved` or `rejected` |
| reviewed_by, reviewed_at, review_note | | set when reviewed; a rejection must have a note |
| published_id | INTEGER | id of the item created on approval |
| created_at, updated_at | TEXT | |

#### `event_guests`

Sign-ups for public events made without an account. They share the event's capacity with `event_registrations`.

| Column | Type | Notes |
|---|---|---|
| id | INTEGER | PK |
| event_id | INTEGER | → events, cascade delete |
| member_id | INTEGER | → members; set when the email or phone matches exactly one member |
| full_name | TEXT | required |
| email, phone | TEXT | at least one required; email lower-cased, phone digits only |
| status | TEXT | `registered` or `cancelled` |
| cancel_token_hash | TEXT | SHA-256 of the cancellation code shown once to the person |
| checked_in_at, checked_in_by | | attendance |
| created_at | TEXT | |

`announcements`, `events` and `documents` also have `is_public` (0/1, default 0): whether the item can be read without signing in.
