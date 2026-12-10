# WFMUCW Management System

Landing page (`/`), member app (`/app/`), administration dashboard (`/admin/`) and REST API (`/api/v1`) for the World Federation of Methodist and Uniting Church Women. PHP 8.3+, SQLite or Postgres (Supabase), no third-party packages. Runs on a classic PHP server or on Vercel.

Features:
- Members and membership cards with QR verification
- Announcements with delivery and read tracking
- Events with registration and check-in
- Maker-checker finance with immutable records and CSV/XLSX/PDF exports
- Documents
- An opt-in member directory
- Moderated prayer requests
- Email over SMTP
- Unit-scoped roles across National → Province → District → Branch

## Quick start

```sh
cp .env.example .env    # set APP_ENV=development and local paths
php bin/console.php migrate
php bin/console.php seed-dev
php -S localhost:8080 -t public public/index.php
```

## Documentation

| Guide | |
|---|---|
| [Deploy on Cloudflare (free plan)](docs/DEPLOY_CLOUDFLARE.md) | Worker + Durable Object database + R2 files, secrets, first admin, CPU limit |
| [User manual](docs/USER_MANUAL.md) | Step-by-step guide with screenshots for members, leaders, treasurers and the Super Administrator |
| [Deploy on Vercel with Supabase](docs/DEPLOY_VERCEL_SUPABASE.md) | Supabase database and storage, Vercel project, environment variables, limits |
| [Deployment guide](docs/DEPLOYMENT_GUIDE.md) | Local setup, production install, web server, cron, backups, upgrades, security checklist |
| [User guide](docs/USER_GUIDE.md) | Member app and administration dashboard, screen by screen |
| [API documentation](docs/API_DOCUMENTATION.md) | Authentication, conventions, errors, every endpoint |
| [Architecture](docs/ARCHITECTURE.md) | Request lifecycle, scoped authorisation model, domain rules, frontend |
| [Database design](docs/DATABASE_DESIGN.md) | Migrations, entity overview, integrity triggers, table reference |
| [Testing report](docs/TESTING_REPORT.md) | What the 318 backend checks cover, browser tests, known limits |

## Tests

```sh
php tests/run.php        # backend: 318 checks, throwaway database
```

Set `TEST_WORKER_URL=http://127.0.0.1:8787` to run the same checks against the Cloudflare Worker (`worker/`).

Browser tests (Playwright) are in `tests/e2e/`.
