# Deploying on Vercel with Supabase

This setup runs the PHP API as a Vercel serverless function, serves the landing page, member app and
administration straight from `public/`, keeps data in Supabase Postgres and uploaded files in a private
Supabase Storage bucket. For a classic server with SQLite, see [DEPLOYMENT_GUIDE.md](DEPLOYMENT_GUIDE.md).

## How it fits together

| Piece | Where it runs |
|---|---|
| `/`, `/app/`, `/admin/`, `/assets/` | Vercel static hosting (from `public/`) |
| `/api/*` | `api/index.php` on the community PHP runtime [`vercel-php`](https://github.com/vercel-community/php) |
| Database | Supabase Postgres, through `DATABASE_URL` (schema in `database/pgsql/`) |
| Uploads (documents, photos, proofs) | Supabase Storage, private bucket, through the service role key |
| Event reminders, clean-up | Vercel Cron calls `/api/v1/cron/run` daily |
| Scheduled announcements | Published on the next API request after their time; no cron needed |

The app chooses Postgres whenever `DATABASE_URL` is set and SQLite otherwise, so local development and the
test suite keep working without Supabase.

## 1. Create the Supabase project

1. Create a project at supabase.com. Note the database password you choose.
2. **Project Settings → Database → Connection string**:
   - Copy the **Transaction pooler** URI (port **6543**). This becomes `DATABASE_URL` on Vercel. Serverless
     functions open many short connections, which the pooler is built for.
   - Copy the **Session pooler** or **Direct** URI (port **5432**) as well; use it from your own computer to run migrations.
   - Add `?sslmode=require` to the end of both if it is not there.
3. **Storage → New bucket**: name it `uploads` and leave **Public bucket off**. Files are only ever served
   through the API, which checks who may see each one.
4. **Project Settings → API**: copy the **Project URL** (`SUPABASE_URL`) and the **service_role** key
   (`SUPABASE_SERVICE_ROLE_KEY`). The service role key bypasses Supabase's row security: keep it only in Vercel's
   environment variables and your local `.env`, never in browser code or in git.

The app does not use Supabase Auth or the Supabase client libraries; it keeps its own accounts, roles and
audit log in the database. Its tables are not exposed through Supabase's auto-generated REST API to the
browser, because no browser code uses the anon key. To be strict, you can turn on Row Level Security on every
table with no policies; the app connects as the database owner and is not affected.

## 2. Create the tables

From the project folder on your computer, with PHP 8.3+ and the `pdo_pgsql` extension:

```powershell
$env:DATABASE_URL = "postgresql://postgres.<ref>:<password>@aws-0-<region>.pooler.supabase.com:5432/postgres?sslmode=require"
php bin/console.php migrate
php bin/console.php create-admin you@example.org "Your Name"
Remove-Item Env:DATABASE_URL
```

`migrate` applies every file in `database/pgsql/` that has not run yet and seeds roles, permissions and
categories. `create-admin` creates the first Super Administrator; type the password when it waits for input
(at least 8 characters, letters and numbers). On Windows the password is visible while you type it. Run `migrate` again after each update that adds
a migration. Do **not** run `seed-dev` against the live database: it creates demo accounts with a known password.

## 3. Create the Vercel project

1. Push the repository to GitHub (or GitLab/Bitbucket) and **Add New → Project** in Vercel, importing it.
2. **Framework preset: Other.** Leave build and output settings as they are; `vercel.json` sets them.
3. **Environment Variables** (Production, and Preview if you use previews):

| Name | Value |
|---|---|
| `APP_ENV` | `production` |
| `APP_URL` | `https://<your-domain>` |
| `APP_TIMEZONE` | for example `Africa/Harare` |
| `APP_CURRENCY` | for example `USD` |
| `DATABASE_URL` | the **Transaction pooler** URI (port 6543) |
| `SUPABASE_URL` | `https://<ref>.supabase.co` |
| `SUPABASE_SERVICE_ROLE_KEY` | the service_role key |
| `SUPABASE_BUCKET` | `uploads` |
| `STORAGE_DRIVER` | `supabase` |
| `UPLOAD_MAX_MB` | `4` (Vercel rejects request bodies over about 4.5 MB) |
| `CRON_SECRET` | a long random string (Vercel Cron sends it automatically) |
| `TRUSTED_PROXY` | `1` (Vercel sets the visitor's address in `X-Forwarded-For`) |
| `MAIL_DRIVER`, `MAIL_*` | your SMTP provider, as in `.env.example` |

4. Deploy. Then open `https://<your-domain>/api/v1/health`: it should answer `{"data":{"status":"ok"...}}`.
5. Sign in at `/admin/` with the account from `create-admin`.

## 4. Things to know

- **Upload size.** Documents can be up to 15 MB on a normal server, but Vercel limits each request to about
  4.5 MB, so set `UPLOAD_MAX_MB=4`. Members see the limit in the error message if a file is too large.
- **Cron on the Hobby plan** may run at most once a day, which is what `vercel.json` asks for (05:00 UTC): event
  reminders go out once a day for events in the next 24 hours. On Pro you can change the schedule, for example to
  `0 * * * *` for hourly.
- **PHP runtime.** Vercel has no official PHP runtime; `vercel-php` is maintained by the Vercel community. Check
  its releases for the newest version and update `vercel.json` if needed. It must provide PHP 8.3 or newer with
  `pdo_pgsql`, `curl`, `gd`, `fileinfo`, `mbstring` and `zip`. If `gd` were missing, profile photo uploads would fail
  while everything else keeps working.
- **Logs** go to the Vercel function logs (Project → Logs). Mail sent with `MAIL_DRIVER=log` appears there too.
- **Backups.** Supabase backs up the database daily on paid plans. Storage files are not in those backups; copy
  the bucket separately if you need to.
- **Previews** use the same environment variables unless you set different ones for Preview. Point Preview at a
  separate Supabase project if you do not want test deployments touching live data.

## Testing against Postgres locally

The same backend checks can run on any empty, throwaway Postgres database. Its `public` schema is dropped and
recreated, so never point this at Supabase or anything with real data:

```powershell
docker run -d --name wfm-pg -e POSTGRES_PASSWORD=devpg -e POSTGRES_DB=wfm -p 54329:5432 postgres:16-alpine
$env:TEST_DATABASE_URL = "postgresql://postgres:devpg@127.0.0.1:54329/wfm"
php tests/run.php
Remove-Item Env:TEST_DATABASE_URL
```

## Keeping the two schemas in step

`database/` holds the SQLite migrations and `database/pgsql/` the Postgres ones, with the same file names. A new
migration needs a file in each. The Postgres files differ only where the databases do: identity columns instead of
`INTEGER PRIMARY KEY`, a `lower(email)` unique index instead of `COLLATE NOCASE`, and PL/pgSQL functions for the
integrity triggers.
