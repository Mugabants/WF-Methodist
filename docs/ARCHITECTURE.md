# Architecture

The WFMUCW Management System serves the World Federation of Methodist and Uniting Church Women through three surfaces that share one backend:

| Surface | URL | Audience | Storage of the sign-in token |
|---|---|---|---|
| Member app (installable PWA) | `/app/` | Every member | `localStorage` (30-day token) |
| Administration dashboard | `/admin/` | Leaders, treasurers, administrators | `sessionStorage` (12-hour token) |
| REST API | `/api/v1` | Both apps; future native apps | Bearer token |

It runs on **PHP 8.3+** with **SQLite** (single server) or **Postgres** (Supabase, chosen when `DATABASE_URL` is set; schema in `database/pgsql/`), and has **no third-party packages**, either server-side or in the browser. That keeps hosting cheap and the attack surface small. The trade-off is that the code includes small, purpose-built pieces (XLSX/PDF writers, a ZIP writer, an SMTP client, a QR encoder, SVG charts) where a library would normally be used.

## Repository layout

```
bin/console.php          CLI: migrate, create-admin, seed-dev, send-reminders, mail-test
database/*.sql           Migrations, applied in file-name order (schema.sql, then schema_002_*.sql, ...)
src/front.php            Front controller: /api/* → Kernel, everything else → static files with CSP headers
public/index.php         One-line entry for local/classic hosting (api/index.php on Vercel)
public/app/              Member PWA shell (index.html, manifest, service worker)
public/admin/            Admin shell
public/assets/js/        core.js (shared), app.js (member), admin*.js (admin modules)
public/assets/css/       design.css (tokens + primitives), app.css, admin.css
src/Core/                Framework: Config, Db, Http (Request/Response), Kernel+Router, Policy, Validator, Support
src/Controllers/         One controller per area (Auth, Member, Comms, Event, Finance, Org, User, Content,
                         Report, Card, Directory, Prayer)
src/Services/            Domain logic shared by controllers (Auth, Members, Announcements, Files, Exporter,
                         Setup, Community)
storage/                 Development database, uploads and logs (production paths come from .env)
tests/run.php            Backend test suite (in-process, throwaway database)
tests/e2e/               Playwright browser tests, accessibility checks and screen captures
```

## Request lifecycle

```
HTTP request
  └─ public/index.php
       ├─ not /api/*  → serve file from public/ with CSP, nosniff, frame-deny headers
       └─ /api/*      → Request::fromGlobals() → Kernel::handle()
            1. strip /api/v1 prefix (anything else is 404)
            2. global rate limit per IP (RATE_LIMIT_PER_MIN)
            3. publish any scheduled announcements that are now due
            4. Router::dispatch()
                 • match method + path pattern ({id} placeholders)
                 • per-route rate limit if declared
                 • unless public: Bearer token → Auth::authenticate() → $request->user
                 • if the route declares a permission: Policy::require()
                 • block everything except /me* while must_change_password is set
                 • call Controller::method(Request) → Response (arrays are wrapped as {"data": ...})
            5. map exceptions: ApiException → its status; constraint/trigger violations → 409; anything else → 500 (logged)
            6. add security headers (nosniff, DENY, no-store, ...)
```

Every response is JSON with either `{"data": ...}` (plus `meta` for paginated lists) or `{"error": {"message": ..., "errors": {field: [messages]}}}`.

## Authorisation model

Authorisation is the most important design decision in the system.

- The organisation is a tree of **units** (`org_units`): National → Province → District → Branch. The levels are data (`org_unit_types`), not code. Each unit stores a materialised **path** such as `/1/4/9/`.
- A **role** is a named set of **permissions** (for example `finance.approve`). Roles are editable by holders of `roles.manage`.
- A user gets a **role assignment** at a unit. The permission then applies to that unit **and everything below it**. `Policy::canInPath()` is a simple path-prefix check, and `Policy::scopeWhere()` turns the user's scopes into a SQL `LIKE` filter, so every list query is scoped in the database rather than filtered afterwards.
- Route-level checks (`'perm' => ...` in `routes.php`) answer "may this user do this at all?". Controllers then check the specific unit ("may they do it *here*?").
- Member-facing endpoints (feed, events, documents, directory, prayer wall) work from the member's own unit path instead of permissions.

Default roles (see `Services/Setup.php`): Super Administrator, National Administrator, Provincial/District/Branch Administrator, Treasurer, General Member. When an upgrade adds a permission, `migrate` grants it to the roles that include it by default and leaves any customised roles otherwise untouched.

## Key domain rules

**Finance** is designed to be audit-proof:
- Amounts are stored as integer minor units (`amount_minor`), never floats.
- Maker-checker: the person who records a transaction can never approve it.
- Once a transaction has been decided, it is immutable, and nothing can be deleted. Database triggers (SQLite triggers, or PL/pgSQL functions on Postgres) enforce this, so even a bug or direct SQL cannot rewrite history. Mistakes are fixed with a **reversal** (a correction entry), which also needs approval.
- Statements and published summaries count approved records only. Reversals are netted.
- Published member-facing summaries contain totals only, never individual contributions.

**Communications.** Announcements target one or more units. Delivery is materialised in `announcement_recipients` when an announcement is published (immediately or at its scheduled time), which gives exact delivery and read counts.

**Membership card.** Each member has one active card with a random verification token. The QR code points to a public verification page, which shows only the first name, the surname initial, the branch and the status.

**Member directory** (opt-in). Members are hidden unless they opt in, and they choose separately whether to show their phone and email. Only active members can browse it, scoped to their own branch or their district (the sister branches under the same parent). Opting out takes effect immediately, including for photo access.

**Prayer requests.**
- A request goes either to the **branch wall** or to **leaders only**.
- Wall requests must be approved by someone with `prayers.moderate` before they appear.
- "Anonymous" hides the author from other members but never from moderators.
- Wall entries show the author as first name plus surname initial.
- Members can mark "I prayed" (one per member) and authors can mark a request answered or withdraw it.

**Audit.** Security-relevant and data-changing actions write to `audit_logs`, which triggers make append-only.

## Frontend

Both apps are plain ES2020 single-page apps with hash routing:
- `core.js` provides a hyperscript helper `h()`. It turns every string into a **text node**, so user content can never inject markup. The CSP (`script-src 'self'`, no inline script) is a second layer of defence.
- `core.js` also provides the API client, modal/toast/form primitives with accessible labelling and error wiring, and dependency-free SVG charts.
- The admin app registers routes through `window.A.route()`, so each admin module (`admin-comms.js`, `admin-finance.js`, `admin-org.js`) adds its own screens. The navigation shows only the sections the user's permissions allow.
- The member app is installable. Its service worker caches only the app shell (network-first) and never caches API responses or member data.

## External integrations

| Concern | Driver setting | Implemented drivers |
|---|---|---|
| Email | `MAIL_DRIVER` | `log` (writes to `mail.log`), `smtp` (STARTTLS/TLS, AUTH LOGIN; see `Core/Support.php`) |
| Push notifications | `PUSH_DRIVER` | `log` only. In-app notifications are stored in the database and shown in the member app. |

Mail failures are logged and never shown to the user. This keeps "forgot password" from revealing anything and stops a mail outage from breaking requests.
