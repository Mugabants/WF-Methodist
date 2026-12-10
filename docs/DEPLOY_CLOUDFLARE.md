# Deploy on Cloudflare (free plan)

The `worker/` folder is a TypeScript port of the PHP backend that runs on Cloudflare Workers. The member app, the
admin app and the landing page in `public/` are unchanged and are served as static files.

| Piece | Cloudflare product | Free plan allowance |
|---|---|---|
| Pages and scripts in `public/` | Workers Static Assets | Unlimited requests for static files |
| `/api/*` | A Worker | 100,000 requests a day, 10 ms CPU per request |
| Database | One SQLite-backed Durable Object | 5 GB, 5 million rows read and 100,000 rows written a day |
| Uploaded files (photos, proofs, documents) | R2 bucket `wf-methodist-files` | 10 GB, 1 million writes and 10 million reads a month |
| Daily job (scheduled announcements, event reminders, token clean-up) | Cron Trigger, 04:00 UTC | 5 triggers per account |

Why a Durable Object and not D1: the PHP code does about 30 multi-step updates inside database transactions
(finance approvals, corrections, member numbering, publishing). D1 cannot hold a transaction across statements.
A single SQLite Durable Object can, and because it is the only writer, two requests can never interleave halfway
through an update.

## What you need

- A Cloudflare account (free).
- Node.js 20 or newer.
- R2 must be turned on once in the dashboard (**R2 Object Storage**). Cloudflare may ask for a card to activate
  R2. Usage within the free allowance above is not charged.

## 1. Install and sign in

```powershell
cd worker
npm install
npx wrangler login
```

`wrangler login` opens a browser window; sign in there yourself.

## 2. Create the file bucket

```powershell
npx wrangler r2 bucket create wf-methodist-files
```

## 3. Deploy

```powershell
npx wrangler deploy
```

The output shows the address, for example `https://wf-methodist.<your-subdomain>.workers.dev`. The database
tables are created automatically on the first request.

## 4. Settings

Settings that are not secret go in `worker/wrangler.jsonc` under `vars` (then deploy again):

| Name | Example | Notes |
|---|---|---|
| `APP_URL` | `https://wf-methodist.example.workers.dev` | Used in password-reset links and event emails. **Add this.** |
| `APP_TIMEZONE` | `Africa/Harare` | |
| `APP_CURRENCY` | `USD` | |
| `UPLOAD_MAX_MB` | `10` | |
| `MAIL_DRIVER` | `smtp` | `log` only writes emails to the Worker logs |
| `MAIL_HOST`, `MAIL_PORT`, `MAIL_ENCRYPTION`, `MAIL_FROM`, `MAIL_FROM_NAME` | `smtp.example.org`, `587`, `tls`, ... | Port 25 is blocked on Workers; use 587 (`tls`) or 465 (`ssl`) |
| `PASSWORD_ITERATIONS` | `100000` | See "CPU limit" below |

Secrets are typed in at a hidden prompt and never stored in the repository:

```powershell
npx wrangler secret put CRON_SECRET
```

```powershell
npx wrangler secret put MAIL_USERNAME
```

```powershell
npx wrangler secret put MAIL_PASSWORD
```

`CRON_SECRET` is only needed if something outside Cloudflare should call `/api/v1/cron/run`. The built-in Cron
Trigger runs the daily job without it.

## 5. Create the first Super Administrator

This is a one-time step. First set a long random setup token (at least 16 characters) at the hidden prompt:

```powershell
npx wrangler secret put SETUP_TOKEN
```

Then run this, replacing the address, the token, the email and the name. PowerShell asks for the password
without showing it:

```powershell
$pw = Read-Host "Password for the first admin" -AsSecureString; $body = @{ email = "you@example.org"; name = "Your Name"; password = [Net.NetworkCredential]::new('', $pw).Password } | ConvertTo-Json; Invoke-RestMethod -Method Post -Uri "https://wf-methodist.<your-subdomain>.workers.dev/api/v1/setup/first-admin" -Headers @{ Authorization = "Bearer <your setup token>" } -ContentType "application/json" -Body $body
```

The password must be at least 8 characters and contain letters and numbers. The endpoint refuses once a
Super Administrator exists. Then remove the token:

```powershell
npx wrangler secret delete SETUP_TOKEN
```

Sign in at `/admin/` and create the organisation structure, roles and other accounts there.

## 6. Custom domain (optional)

In the dashboard: **Workers & Pages → wf-methodist → Settings → Domains & Routes → Add → Custom domain**. The
domain's DNS must be on Cloudflare. Update `APP_URL` afterwards.

## CPU limit and passwords

On the free plan each request may use about 10 ms of CPU time. Password hashing (PBKDF2-SHA256,
100,000 rounds) is the only heavy step and runs on sign-in, registration and password changes. If sign-ins fail
with Cloudflare error 1102 ("Worker exceeded resource limits"), either:

- lower `PASSWORD_ITERATIONS` (for example to `50000`) and deploy again — existing hashes keep working and are
  re-hashed at the new strength on the next sign-in, or
- move to Workers Paid ($5 a month, 30 s of CPU per request), which removes the concern entirely.

Watch for this in **Workers & Pages → wf-methodist → Logs** during the first days.

## Backups

The database lives inside the Durable Object, which Cloudflare stores redundantly. There is no one-click
database export, so for an offline copy use the CSV and Excel exports in the admin app (members, finance) on a
regular schedule.

## Local development and tests

```powershell
cd worker
npx wrangler dev --var APP_ENV:testing
```

The site is then at `http://127.0.0.1:8787`. In another terminal, from the project folder, run the backend
checks against the Worker:

```powershell
$env:TEST_WORKER_URL = "http://127.0.0.1:8787"; php tests/run.php
```

`APP_ENV=testing` turns on the test-only `/api/v1/__test/*` endpoints that reset the database (with the dev
accounts) and inspect it. They return 404 in production. `npm run check` type-checks the Worker.

## How the code maps to the PHP version

| PHP (`src/`) | Worker (`worker/src/`) |
|---|---|
| `routes.php`, `Core/Kernel.php` | `routes.ts`, `kernel.ts` |
| `Core/Db.php` (PDO) | `core/db.ts` (Durable Object SQL, `transactionSync`) |
| `Core/Http.php`, `Core/Validator.php`, `Core/Policy.php`, `Core/Support.php` | `core/*.ts` |
| `Services/*.php` | `services/*.ts` |
| `Controllers/*.php` | `controllers/*.ts` (grouped: members, org, comms, events, finance, prayers, submissions, auth) |
| `database/*.sql` | Same files, bundled into the Worker |
| Local disk or Supabase Storage | R2 |
| `password_hash` (argon2id/bcrypt) | PBKDF2-SHA256 (Web Crypto) |
| gd image re-encoding | Metadata (EXIF, GPS, comments) is stripped from photos without re-encoding |

Behaviour, messages and permissions are the same. A change to the backend now has to be made in both
versions, or the PHP version retired.
