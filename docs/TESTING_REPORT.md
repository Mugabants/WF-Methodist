# Testing report

_Last run: 10 December 2026, PHP 8.5.12 (Windows, without ext-zip), SQLite via pdo_sqlite._

## Backend suite: `php tests/run.php`

It runs in-process against a throwaway SQLite database seeded with development data. It needs no web server and no network, apart from a local fake SMTP server it starts itself. The exit code is non-zero if any check fails.

**Result: 318 passed, 0 failed.**

| Area | Checks | What is covered |
|---|---:|---|
| Authentication | 22 | Login and lockout, token expiry and revocation, registration, password rules, reset flow, forced password change |
| Account activation | 6 | Deactivated accounts and their existing tokens stop working immediately; reactivation; scope limits; admins cannot deactivate themselves |
| Authorisation and scope | 20 | Every admin route refuses members; branch, district and national scoping; no access across branches |
| Members | 19 | Create, edit, status changes, search, CSV import validation, export with formula-injection protection, numbering, photos |
| Membership card | 8 | Verification shows minimal data; reissue revokes the old QR; inactive cards |
| Announcements | 17 | Targeting, scheduling, delivery and read counts, attachments, visibility |
| Events | 15 | Targeting, registration, capacity, cancellation, check-in, reports |
| Finance | 67 | Validation, maker-checker, reversals, database-level immutability, statements and roll-ups, CSV/XLSX/PDF export, obligations, published summaries, audit |
| Documents and information | 10 | Unit-scoped visibility and downloads, permissions |
| Analytics dashboard | 3 | Totals match the database; scoping |
| Member directory | 15 | Off by default; only chosen fields shared; branch and district scope; other districts excluded; pending and inactive members excluded; photo access follows opt-in; opting out takes effect immediately |
| Prayer requests | 25 | Moderation before the wall; leaders-only never on the wall; anonymity towards members but not moderators; "I prayed" once per member; author-only answered and withdraw; notifications; scope; audit |
| Submissions and approval | 36 | Any active member can submit news, events and documents; pending items hidden from feed, events and documents; validation (past or reversed event times, missing file, unknown kind); pending members blocked; pending file visible only to submitter and approver; approver scope; rejection needs a reason and notifies; approval publishes to the branch only and credits the author; no double review; withdraw only while pending; admin creates a Content approver who can approve but nothing else; approvers' own items publish at once; role granting; audit |
| Access without signing in | 31 | Only items marked public are listed or opened; branch filter; making items public or private afterwards (published news stays otherwise locked); guest sign-up needs email or phone, rejects duplicates, links to a matching member, shares capacity with app sign-ups; cancel code stored hashed, cancel frees the place; cancelled and members-only events refuse sign-ups; guests in attendee list, check-in and report; public document download only for public documents; no access to other files through a public item; approver can publish a submission as public |
| Supabase file storage and cron | 10 | Against a fake Storage server: uploads go to the bucket with the service key and correct content type, downloads fetch them back, deletes remove them, a storage failure returns 502 with no half-saved record, `UPLOAD_MAX_MB` caps size; cron endpoint hidden without the right secret and runs the jobs with it |
| Email (SMTP) | 5 | MIME encoding; header-injection protection; AUTH and delivery against a fake server; rejected recipient; "forgot password" survives a mail outage |
| Input hardening | 9 | 404/405 handling, XSS stored as text, security headers, pagination clamping, injection attempts, unauthenticated file access |

### Fixed in this round

- **XLSX export needed ext-zip.** On hosts without the zip extension, Excel export failed with a 500 and the test suite crashed. `Exporter::zip()` now writes the archive in pure PHP (DEFLATE with CRC-32), and the test reads it back with its own parser, which also verifies the CRCs.
- **PHP 8.4+ deprecations.** `fputcsv`/`fgetcsv` now pass `escape: ""` explicitly (RFC 4180 behaviour), removing the deprecation warnings on every CSV export and import.
- **Upgrade path for new permissions.** Previously `migrate` never granted a permission added in a later release to existing roles. It now grants new permissions to the default roles that should have them.

## Browser tests: `tests/e2e/`

`e2e.py` (user journeys), `a11y.py` (contrast, target size, names, landmarks, reflow, focus) and `screens.py` (visits every screen and captures console errors and failed requests). They need Playwright for Python and a running development server; see the header of each file.

**Not run in this round.** Playwright is not installed on the test machine. Instead, the new screens were checked by hand in a browser against the development server:

- Member app: posting a prayer request, the *My requests* status, and directory opt-in and listing at 375 px width.
- Admin: the prayer moderation queue, the pending badge, and approving a request.

No console errors were seen.

To run them:

```sh
pip install playwright && playwright install chromium
php -S 127.0.0.1:8080 -t public public/index.php     # with a seeded dev database
python tests/e2e/e2e.py ./shots
python tests/e2e/a11y.py
```

`e2e.py` and `screens.py` do not yet cover the directory and prayer screens. Add them before relying on the browser suite for this release.

## Known limits

- Push notifications have only a logging driver. In-app notifications work fully.
- Automated accessibility checks cover only part of WCAG 2.1 AA. Keyboard-only and screen-reader passes by a person are still needed.
- SMTP was tested against a local fake server without TLS. Check STARTTLS and implicit TLS against the real provider with `php bin/console.php mail-test` after deployment.
- Load testing has not been done. SQLite in WAL mode suits the expected load (thousands of members, light concurrent writes). A very large federation would need a review.
