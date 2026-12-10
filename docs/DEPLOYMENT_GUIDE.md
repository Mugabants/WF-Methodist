# Deployment guide

## Requirements

- PHP **8.3 or newer** with `pdo_sqlite`, `mbstring`, `openssl`, `fileinfo`, `iconv`, `zlib` (for compressed XLSX) and `gd` (for photo processing). `ext-zip` is **not** needed.
- A web server that can pass requests to PHP: nginx with PHP-FPM, Apache with mod_php or PHP-FPM, or Caddy.
- HTTPS. The member app is a PWA, and browsers require HTTPS to install it.
- An SMTP account for outgoing email (password resets). Without one, emails are only written to the mail log.

There are no Composer or npm dependencies and no build step.

## 1. Run locally (development)

```sh
cp .env.example .env          # then set APP_ENV=development and local paths (see below)
php bin/console.php migrate   # create the database
php bin/console.php seed-dev  # optional: clearly marked DEV data; refused when APP_ENV=production
php -S localhost:8080 -t public public/index.php
```

Open http://localhost:8080/app/ (member app) or http://localhost:8080/admin/ (administration).

Every seeded account uses the password printed by `seed-dev`. The accounts are `dev.national@example.test`, `dev.provincial@`, `dev.district@`, `dev.branch@`, `dev.treasurer@` and `dev.member1@` to `dev.member28@`.

A minimal development `.env`:

```ini
APP_ENV=development
APP_URL=http://localhost:8080
APP_DB=/absolute/path/to/project/storage/dev.sqlite
APP_UPLOAD_DIR=/absolute/path/to/project/storage/uploads
APP_LOG_DIR=/absolute/path/to/project/storage/logs
MAIL_DRIVER=log
```

## 2. Production install

```sh
# as root, once
useradd --system --home /srv/wfmucw wfmucw
mkdir -p /var/lib/wfmucw/uploads /var/log/wfmucw
chown -R wfmucw:www-data /var/lib/wfmucw /var/log/wfmucw
chmod 750 /var/lib/wfmucw /var/lib/wfmucw/uploads /var/log/wfmucw

# deploy the code (git clone, rsync or unzip) to /srv/wfmucw/app, then:
cd /srv/wfmucw/app
cp .env.example .env && chmod 640 .env && chown wfmucw:www-data .env
# edit .env: APP_ENV=production, APP_URL, APP_DB, APP_UPLOAD_DIR, APP_LOG_DIR, MAIL_* (see below)
sudo -u www-data php bin/console.php migrate
sudo -u www-data php bin/console.php create-admin admin@your-domain.org "Full Name"   # prompts for a password
```

Keep the database, uploads and logs **outside** `public/`. Only `public/` should be reachable from the web.

### Environment reference (`.env`)

| Key | Purpose |
|---|---|
| `APP_ENV` | `production`, `development` or `testing` |
| `APP_URL` | Public base URL, used in password-reset links |
| `APP_TIMEZONE`, `APP_CURRENCY` | Defaults: `Africa/Harare`, `USD` |
| `APP_DB`, `APP_UPLOAD_DIR`, `APP_LOG_DIR` | Absolute paths outside the web root |
| `RATE_LIMIT_PER_MIN` | Global per-IP request limit (default 600) |
| `TRUSTED_PROXY` | `1` only behind a reverse proxy that sets `X-Forwarded-For`; otherwise every visitor shares one rate-limit bucket or, worse, can spoof their IP |
| `MAIL_DRIVER` | `log` or `smtp` |
| `MAIL_HOST`, `MAIL_PORT`, `MAIL_ENCRYPTION` | `tls` = STARTTLS (587), `ssl` = implicit TLS (465), `none` = local relay only |
| `MAIL_USERNAME`, `MAIL_PASSWORD` | SMTP AUTH LOGIN credentials (leave blank for an unauthenticated relay) |
| `MAIL_FROM`, `MAIL_FROM_NAME` | Sender. Use a domain with SPF/DKIM set up for the SMTP provider. |
| `MAIL_TIMEOUT` | Seconds (default 15) |
| `PUSH_DRIVER` | `log` (the only driver; in-app notifications work regardless) |

After setting up mail, check it with:

```sh
sudo -u www-data php bin/console.php mail-test you@your-domain.org
```

### nginx + PHP-FPM

```nginx
server {
    listen 443 ssl http2;
    server_name members.example.org;
    root /srv/wfmucw/app/public;
    client_max_body_size 20m;            # document uploads are limited to 15 MB

    location ~ ^/(app|admin|assets)/ { try_files $uri $uri/ /index.php$is_args$args; }
    location / { try_files $uri /index.php$is_args$args; }

    location = /index.php {
        include fastcgi_params;
        fastcgi_param SCRIPT_FILENAME $document_root/index.php;
        fastcgi_pass unix:/run/php/php8.3-fpm.sock;
    }
    location ~ \.php$ { return 404; }     # never execute anything else
    location ~ /\. { deny all; }
}
```

Static files served directly by nginx bypass the CSP headers that `index.php` adds. Either add them in nginx:

```nginx
add_header Content-Security-Policy "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'" always;
add_header X-Content-Type-Options nosniff always;
add_header X-Frame-Options DENY always;
add_header Referrer-Policy same-origin always;
add_header Strict-Transport-Security "max-age=31536000" always;
```

or route every request through `index.php` (simpler, but slower).

Set `upload_max_filesize = 16M` and `post_max_size = 20M` in `php.ini`.

### Apache

```apache
DocumentRoot /srv/wfmucw/app/public
<Directory /srv/wfmucw/app/public>
    AllowOverride None
    Require all granted
    RewriteEngine On
    RewriteCond %{REQUEST_FILENAME} !-f
    RewriteRule ^ index.php [QSA,L]
</Directory>
```

## 3. Scheduled jobs

```cron
# Event reminders (in-app + push) for events starting within 24 hours
*/30 * * * *  www-data  php /srv/wfmucw/app/bin/console.php send-reminders >> /var/log/wfmucw/cron.log 2>&1
# Nightly database backup (see below)
15 2 * * *    www-data  /srv/wfmucw/backup.sh
```

Scheduled announcements need no cron job. They are published on the first API request after their time.

## 4. Backups

SQLite in WAL mode must be copied with the online backup API, not `cp`:

```sh
#!/bin/sh
# /srv/wfmucw/backup.sh
set -e
D=/var/backups/wfmucw; mkdir -p $D
sqlite3 /var/lib/wfmucw/app.sqlite ".backup '$D/app-$(date +%F).sqlite'"
tar -czf $D/uploads-$(date +%F).tgz -C /var/lib/wfmucw uploads
find $D -type f -mtime +30 -delete
```

Copy backups off the server, because they contain personal and financial data. Test a restore regularly by pointing a development `.env` at a backup copy.

## 5. Upgrading

```sh
cd /srv/wfmucw/app
/srv/wfmucw/backup.sh                     # always back up first
git pull                                  # or copy the new release over the old one
sudo -u www-data php bin/console.php migrate
```

`migrate` applies new `database/*.sql` files and grants newly introduced permissions to the default roles that should have them. Roles you have customised keep their other settings.

The member app's service worker updates itself. Tell users to reload if they do not see new screens.

### Upgrading to the release with the directory and prayer requests

- Migration `schema_002_directory_prayer.sql` is applied automatically.
- The new permission `prayers.moderate` is granted to Super, National, Provincial, District and Branch Administrators. Give it to other roles under **Accounts and roles** if needed.
- Every member starts **unlisted** in the directory. Consider an announcement inviting members to opt in from **More → My profile**.

## 6. Security checklist

- [ ] `APP_ENV=production` (this blocks `seed-dev`)
- [ ] HTTPS with HSTS. The site is not reachable over plain HTTP except to redirect.
- [ ] `.env`, the database, uploads and logs are outside `public/` and not world-readable
- [ ] `TRUSTED_PROXY` matches the real topology
- [ ] Backups are running and a restore has been tested
- [ ] Mail tested with `mail-test`; SPF and DKIM set up for the `MAIL_FROM` domain
- [ ] The first Super Administrator has been created and its password stored safely. Further administrators get their own accounts; shared logins are not used.
