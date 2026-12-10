# API documentation

Base URL: `https://<host>/api/v1`. All bodies are JSON (`Content-Type: application/json`) except file uploads, which use `multipart/form-data`.

## Authentication

```http
POST /api/v1/auth/login
{"email": "member@example.org", "password": "...", "client": "mobile", "device_name": "Pixel 8"}

200 {"data": {"token": "<64 hex chars>", "user": { ...profile... }}}
```

Send the token on every other request: `Authorization: Bearer <token>`.

- `client: "web"` tokens last **12 hours** and `client: "mobile"` tokens last **30 days**. `POST /auth/logout` revokes the current token. `GET /me/sessions` lists active tokens and `DELETE /me/sessions/{id}` revokes one.
- Changing or resetting a password revokes every other session.
- When `user.must_change_password` is true (temporary passwords), every endpoint except `/me*` returns 403 until `POST /me/password` succeeds.
- Login is rate-limited to 30 attempts per IP and 8 per email address every 15 minutes. Failed logins are audited.

`GET /me` returns the profile: `permissions` (list), `scopes` (permission → unit path prefixes), `roles`, and `member` (null if the account has no membership).

## Conventions

**Success.** The response is `{"data": ...}`. Lists that page also include `meta`:

```json
{"data": [...], "meta": {"page": 1, "per_page": 25, "total": 83, "last_page": 4}}
```

Use `?page=` and `?per_page=` (clamped to 1–200).

**Errors:**

```json
{"error": {"message": "Validation failed", "errors": {"email": ["Must be a valid email address."]}}}
```

| Status | Meaning |
|---|---|
| 400 | Malformed JSON |
| 401 | Missing, invalid or expired token |
| 403 | Signed in but not allowed (wrong permission, outside your scope, membership not active, password change required) |
| 404 | Not found. Also returned for records you may not see, so their existence is not revealed. |
| 405 | Wrong method for an existing path |
| 409 | Conflict with existing data or a database rule (duplicate reference, immutable finance record, already reviewed) |
| 422 | Validation failed; see `errors` |
| 429 | Rate limit reached |
| 500 | Server error (details are logged, never returned) |

**Scope.** Admin endpoints return and accept only records inside the caller's scope: the units where they hold the required permission, plus everything below them. Requests that target a unit outside that scope get 403.

**Money.** Amounts are sent as decimal strings (`"25.00"`) and returned both as strings and as integer `*_minor` values.

**Dates.** `YYYY-MM-DD`. Date-times are `YYYY-MM-DD HH:MM:SS` in the server time zone.

## Selected endpoints in detail

### Member directory (opt-in)

```http
GET /api/v1/me/directory
200 {"data": {"opt_in": false, "show_phone": false, "show_email": false}}

PUT /api/v1/me/directory
{"opt_in": true, "show_phone": true, "show_email": false}
```

Turning `opt_in` off also clears both sharing choices.

```http
GET /api/v1/directory?scope=branch|district&q=<name>&page=1
200 {"data": [{"id": 17, "first_name": "Mary", "last_name": "Banda", "unit_name": "Hope Branch",
               "phone": "+263 77 ...", "email": null, "photo_attachment_id": 6, "is_me": false}],
     "meta": {..., "scope": "branch", "listed": true}}
```

- Requires an **active** membership (403 otherwise).
- `district` covers the caller's parent unit and all of its branches.
- `phone` and `email` are null unless that member chose to show them.
- `meta.listed` tells the caller whether they are listed themselves.
- Photos of listed members can be fetched with `GET /attachments/{photo_attachment_id}` by anyone who can see them in the district directory.

### Prayer requests

```http
POST /api/v1/prayers
{"body": "Please pray for ...", "is_anonymous": false, "visibility": "branch" | "leaders"}
201 {"data": {"id": 12, "status": "pending"}}
```

- Requires an active membership. `body` must be 5–1000 characters.
- A member can have at most 5 requests waiting for review (429 beyond that). The route allows 20 posts per hour.

```http
GET /api/v1/prayers?tab=wall|mine
```

- `wall`: approved branch-wall requests from the caller's branch, with unanswered requests first.
- `mine`: the caller's own requests in any status.

Each item includes `author` (first name and surname initial, or null when anonymous and not yours), `prayed_count`, `i_prayed`, `is_mine`, `status`, `visibility` and `answered_at`.

| Call | Effect |
|---|---|
| `POST /prayers/{id}/pray` / `DELETE /prayers/{id}/pray` | Add or remove your "I prayed" (once per member). Only for requests on your branch wall. |
| `POST /prayers/{id}/answered` `{"answered": true\|false}` | Author only |
| `DELETE /prayers/{id}` | Author withdraws (deletes) the request |
| `GET /admin/prayers?status=pending\|approved\|hidden&visibility=branch\|leaders` | Moderators (`prayers.moderate`) in scope. Shows the real member name, even for anonymous requests. |
| `GET /admin/prayers/pending-count` | Badge count |
| `POST /admin/prayers/{id}/moderate` `{"decision": "approved"\|"hidden", "note": "..."}` | Approve to the wall (or mark a leaders-only request as read), or keep it off the wall. The member gets an in-app notification. |

### Finance (summary of rules)

- `POST /admin/finance/transactions` records a **pending** entry. `POST .../{id}/decision` `{"decision": "approved"|"rejected", "comment"}` must come from a different user, and a rejection needs a comment.
- An approved entry can only be corrected with `POST .../{id}/correct`, which creates a pending reversal.
- `GET /admin/finance/export?format=csv|xlsx|pdf` exports the scoped ledger with totals.

## Endpoint reference

Access: **public** = no token; **signed in** = any valid token; `permission` = requires that permission (scoped to units as described above). "max n/period" is an extra per-IP rate limit.

### Public

| Method | Path | Access | Handler |
|---|---|---|---|
| GET | `/api/v1/health` | public | Auth::health |
| POST | `/api/v1/auth/register` | public, max 20/1h | Auth::register |
| POST | `/api/v1/auth/login` | public | Auth::login |
| POST | `/api/v1/auth/forgot-password` | public | Auth::forgot |
| POST | `/api/v1/auth/reset-password` | public, max 20/1h | Auth::reset |
| GET | `/api/v1/public/units` | public | Auth::publicUnits |
| GET | `/api/v1/public/verify/{token}` | public, max 60/60s | Member::verify |

### Session / profile (any signed-in user)

| Method | Path | Access | Handler |
|---|---|---|---|
| POST | `/api/v1/auth/logout` | signed in | Auth::logout |
| GET | `/api/v1/me` | signed in | Auth::me |
| PATCH | `/api/v1/me` | signed in | Auth::updateMe |
| POST | `/api/v1/me/password` | signed in | Auth::changePassword |
| POST | `/api/v1/me/photo` | signed in | Auth::myPhoto |
| GET | `/api/v1/me/sessions` | signed in | Auth::sessions |
| DELETE | `/api/v1/me/sessions/{id}` | signed in | Auth::revokeSession |
| POST | `/api/v1/me/device-token` | signed in | Auth::deviceToken |
| GET | `/api/v1/me/card` | signed in | Member::myCard |

### Member app

| Method | Path | Access | Handler |
|---|---|---|---|
| GET | `/api/v1/feed` | signed in | Comms::feed |
| GET | `/api/v1/feed/{id}` | signed in | Comms::feedShow |
| GET | `/api/v1/notifications` | signed in | Comms::notifications |
| POST | `/api/v1/notifications/read-all` | signed in | Comms::readAllNotifications |
| POST | `/api/v1/notifications/{id}/read` | signed in | Comms::readNotification |
| GET | `/api/v1/events` | signed in | Event::memberList |
| GET | `/api/v1/events/history` | signed in | Event::memberHistory |
| POST | `/api/v1/events/{id}/register` | signed in | Event::register |
| DELETE | `/api/v1/events/{id}/register` | signed in | Event::unregister |
| GET | `/api/v1/summaries` | signed in | Finance::memberSummaries |
| GET | `/api/v1/info` | signed in | Org::info |
| GET | `/api/v1/leadership` | signed in | Org::leadership |
| GET | `/api/v1/documents` | signed in | Content::documents |
| GET | `/api/v1/document-categories` | signed in | Content::categories |
| GET | `/api/v1/attachments/{id}` | signed in | Comms::download |

### Member directory (opt-in) and prayer requests

| Method | Path | Access | Handler |
|---|---|---|---|
| GET | `/api/v1/directory` | signed in | Directory::index |
| GET | `/api/v1/me/directory` | signed in | Directory::settings |
| PUT | `/api/v1/me/directory` | signed in | Directory::updateSettings |
| GET | `/api/v1/prayers` | signed in | Prayer::index |
| POST | `/api/v1/prayers` | signed in, max 20/1h | Prayer::create |
| POST | `/api/v1/prayers/{id}/pray` | signed in | Prayer::pray |
| DELETE | `/api/v1/prayers/{id}/pray` | signed in | Prayer::unpray |
| POST | `/api/v1/prayers/{id}/answered` | signed in | Prayer::answered |
| DELETE | `/api/v1/prayers/{id}` | signed in | Prayer::destroy |

### Admin: organisation

| Method | Path | Access | Handler |
|---|---|---|---|
| GET | `/api/v1/admin/units` | signed in | Org::units |
| GET | `/api/v1/admin/unit-types` | signed in | Org::types |
| POST | `/api/v1/admin/unit-types` | signed in | Org::createType |
| POST | `/api/v1/admin/units` | signed in | Org::createUnit |
| PATCH | `/api/v1/admin/units/{id}` | signed in | Org::updateUnit |
| POST | `/api/v1/admin/units/{id}/move` | signed in | Org::moveUnit |
| PUT | `/api/v1/admin/info/{key}` | `info.manage` | Org::updateInfo |

### Admin: users and roles

| Method | Path | Access | Handler |
|---|---|---|---|
| GET | `/api/v1/admin/users` | `users.manage` | User::index |
| POST | `/api/v1/admin/users` | `users.manage` | User::create |
| PATCH | `/api/v1/admin/users/{id}` | `users.manage` | User::update |
| POST | `/api/v1/admin/users/{id}/roles` | `users.manage` | User::assign |
| DELETE | `/api/v1/admin/role-assignments/{id}` | `users.manage` | User::unassign |
| GET | `/api/v1/admin/roles` | `users.manage` | User::roles |
| GET | `/api/v1/admin/permissions` | `users.manage` | User::permissions |
| PUT | `/api/v1/admin/roles/{id}/permissions` | `roles.manage` | User::setRolePermissions |

### Admin: members

| Method | Path | Access | Handler |
|---|---|---|---|
| GET | `/api/v1/admin/members` | `members.view` | Member::index |
| GET | `/api/v1/admin/members/stats` | `members.view` | Member::stats |
| GET | `/api/v1/admin/members/export` | `members.export` | Member::export |
| POST | `/api/v1/admin/members/import` | `members.import` | Member::import |
| POST | `/api/v1/admin/members` | `members.manage` | Member::create |
| GET | `/api/v1/admin/members/{id}` | `members.view` | Member::show |
| PATCH | `/api/v1/admin/members/{id}` | `members.manage` | Member::update |
| POST | `/api/v1/admin/members/{id}/photo` | `members.manage` | Member::photo |
| POST | `/api/v1/admin/members/{id}/card/reissue` | `members.manage` | Member::reissueCard |

### Admin: announcements

| Method | Path | Access | Handler |
|---|---|---|---|
| GET | `/api/v1/admin/announcements` | `announcements.manage` | Comms::adminList |
| POST | `/api/v1/admin/announcements` | `announcements.manage` | Comms::create |
| GET | `/api/v1/admin/announcements/{id}` | `announcements.manage` | Comms::adminShow |
| PATCH | `/api/v1/admin/announcements/{id}` | `announcements.manage` | Comms::update |
| POST | `/api/v1/admin/announcements/{id}/publish` | `announcements.manage` | Comms::publish |
| POST | `/api/v1/admin/announcements/{id}/archive` | `announcements.manage` | Comms::archive |
| POST | `/api/v1/admin/announcements/{id}/attachments` | `announcements.manage` | Comms::attach |

### Admin: events

| Method | Path | Access | Handler |
|---|---|---|---|
| GET | `/api/v1/admin/events` | `events.manage` | Event::adminList |
| POST | `/api/v1/admin/events` | `events.manage` | Event::create |
| GET | `/api/v1/admin/events/{id}` | `events.manage` | Event::adminShow |
| PATCH | `/api/v1/admin/events/{id}` | `events.manage` | Event::update |
| GET | `/api/v1/admin/events/{id}/registrations` | `events.manage` | Event::registrations |
| POST | `/api/v1/admin/events/{id}/checkin` | `events.checkin` | Event::checkin |
| GET | `/api/v1/admin/events/{id}/report` | `events.manage` | Event::report |

### Admin: finance (confidential)

| Method | Path | Access | Handler |
|---|---|---|---|
| GET | `/api/v1/admin/finance/categories` | `finance.view` | Finance::categories |
| GET | `/api/v1/admin/finance/transactions` | `finance.view` | Finance::index |
| POST | `/api/v1/admin/finance/transactions` | `finance.record` | Finance::create |
| GET | `/api/v1/admin/finance/transactions/{id}` | `finance.view` | Finance::show |
| POST | `/api/v1/admin/finance/transactions/{id}/decision` | `finance.approve` | Finance::decide |
| POST | `/api/v1/admin/finance/transactions/{id}/correct` | `finance.correct` | Finance::correct |
| POST | `/api/v1/admin/finance/transactions/{id}/proof` | `finance.record` | Finance::attachProof |
| GET | `/api/v1/admin/finance/pending-count` | `finance.approve` | Finance::pendingCount |
| GET | `/api/v1/admin/finance/statement` | `finance.view` | Finance::statement |
| GET | `/api/v1/admin/finance/export` | `finance.export` | Finance::export |
| GET | `/api/v1/admin/finance/obligations` | `finance.view` | Finance::obligations |
| POST | `/api/v1/admin/finance/obligations` | `finance.record` | Finance::createObligation |
| GET | `/api/v1/admin/finance/summaries` | `finance.publish` | Finance::adminSummaries |
| POST | `/api/v1/admin/finance/summaries` | `finance.publish` | Finance::publishSummary |
| POST | `/api/v1/admin/finance/summaries/{id}/unpublish` | `finance.publish` | Finance::unpublishSummary |

### Admin: prayer moderation

| Method | Path | Access | Handler |
|---|---|---|---|
| GET | `/api/v1/admin/prayers` | `prayers.moderate` | Prayer::adminList |
| GET | `/api/v1/admin/prayers/pending-count` | `prayers.moderate` | Prayer::pendingCount |
| POST | `/api/v1/admin/prayers/{id}/moderate` | `prayers.moderate` | Prayer::moderate |

### Submissions (any signed-in user)

Any active member, or any leader, can propose news, an event or a document for their own branch. It stays private to them and to approvers until someone with `content.approve` for that branch approves it. Items from someone who already holds `content.approve` there are published at once. A user may have at most 10 items waiting.

| Method | Path | Access | Handler |
|---|---|---|---|
| POST | `/api/v1/submissions` | signed in; active member | Submission::create. JSON for `news`/`event`; multipart with `file` for `document` |
| GET | `/api/v1/submissions/mine` | signed in | Submission::mine |
| DELETE | `/api/v1/submissions/{id}` | the submitter, while pending | Submission::withdraw |

### Without signing in

Only items with `is_public = true` are returned. `unit_id` (optional) limits results to what that branch would see: items addressed to the branch or to a unit above it.

| Method | Path | Access | Handler |
|---|---|---|---|
| GET | `/api/v1/public/news` | public | Public::news (`unit_id`, paged) |
| GET | `/api/v1/public/news/{id}` | public | Public::newsShow |
| GET | `/api/v1/public/news/{id}/files/{file}` | public | Public::newsFile |
| GET | `/api/v1/public/events` | public | Public::events: upcoming, with `places_left` |
| GET | `/api/v1/public/events/{id}` | public | Public::eventShow |
| POST | `/api/v1/public/events/{id}/register` | public; 10/hour per IP | Public::register. `full_name` and `email` and/or `phone`. Returns `cancel_token` once |
| GET / DELETE | `/api/v1/public/registrations/{token}` | public; 30/hour per IP | Public::cancel. Shows or cancels a sign-up |
| GET | `/api/v1/public/documents` | public | Public::documents (`unit_id`, `category_id`) |
| GET | `/api/v1/public/documents/{id}/file` | public | Public::documentFile |
| GET | `/api/v1/public/document-categories` | public | Content::categories |

`is_public` is accepted on `POST/PATCH /admin/announcements` (a published announcement accepts a PATCH containing only `is_public`), `POST/PATCH /admin/events`, `POST /admin/documents`, the new `PATCH /admin/documents/{id}`, and `POST /admin/submissions/{id}/review`. Event registrations and reports include sign-ups made without an account (`source: "guest"`); check them in with `guest_id` instead of `registration_id`.

### Admin: approvals

Grant the **Content approver** role (only `content.approve`) to let someone approve without giving them any other admin rights. Branch and higher administrators hold it already.

| Method | Path | Access | Handler |
|---|---|---|---|
| GET | `/api/v1/admin/submissions` | `content.approve` | Submission::adminList (`status`, `kind` filters) |
| GET | `/api/v1/admin/submissions/pending-count` | `content.approve` | Submission::pendingCount |
| POST | `/api/v1/admin/submissions/{id}/review` | `content.approve` | Submission::review. `{"decision":"approved"}` or `{"decision":"rejected","note":"..."}` |

### Admin: documents, reports, audit

| Method | Path | Access | Handler |
|---|---|---|---|
| POST | `/api/v1/admin/documents` | `documents.manage` | Content::upload |
| DELETE | `/api/v1/admin/documents/{id}` | `documents.manage` | Content::destroy |
| GET | `/api/v1/admin/reports/dashboard` | `reports.view` | Report::dashboard |
| GET | `/api/v1/admin/audit` | `audit.view` | Report::audit |
