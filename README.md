# Kartu Kredit Tracker

[![CI](https://github.com/ekoskud/kartukredit-tracker/actions/workflows/ci.yml/badge.svg)](https://github.com/ekoskud/kartukredit-tracker/actions/workflows/ci.yml)

A self-hosted web app to track credit card bills and transactions in Indonesian Rupiah. Server, database and sign-in are included, with no npm dependencies: there is nothing to install besides Node.js. Part of the Ledger Suite, together with Balance Sheet and Garasi.

## Features

- **Dashboard:** limit, balance, available credit, utilization, spending this month, amount owed, due soon and overdue, upcoming payments, spending by category, recent activity.
- **Transactions:** add, edit, delete, search, filter by card or label.
  - **Sorting:** click any column heading (Date, Card, Description, Category, Type, Amount). Click again to reverse. Billing columns sort the same way.
  - **Payments filter:** *Outstanding (since last payment)* shows what was charged after each card's latest payment (cards with no payment show everything). Or pick a specific payment to see the activity between it and the next payment on that card. The bar shows the count and net amount.
  - **Labels:** like email labels, up to 3 per transaction. Five come ready (Personal, Work, Family, Reimbursable, Important). Pick them when adding or editing a transaction, or select several rows and use *Add label* / *Remove label*. Create your own (up to 20, 8 colors) in Settings.
  - **PDF export:** tick the rows you want (the header checkbox selects the page, and *Select all N matching* selects everything the current filter shows), then click *Export PDF*. The PDF is A4 landscape, follows your current sort order, shows label chips, and ends with a summary of purchases, fees, refunds, payments and the net change in balance.
- **Cards:** limit, statement closing day, payment due day, annual fee. Balances are calculated from transactions.
  - **Shared limits:** when the bank gives several cards one credit limit, use *Share a limit* on the Cards page. Those cards then show the same available credit and utilization, and totals count the limit once. Each card keeps its own balance, and its own limit applies again when it stops sharing.
- **Installments:** add a bank installment once (monthly amount, number of months, next billing date) and each month is recorded as a Purchase such as "Power Cash 3/12" on its billing date, with the labels of the month before.
  - **Credit limit:** the bank holds the limit for every month that is not billed yet, so the app does too: available = limit - held by installments - balance. Billing a month moves it from held to balance, and paying the bill frees it. The held part is striped in the utilization bars. "Balance" stays the balance of your transactions. Turn off *Uses the card's credit limit* for installments that do not hold it.
  - **Do not record the original full purchase** as well: it would count twice.
  - **Found in your transactions:** months you recorded by hand (a Purchase ending in "3/12") can be tracked in one tap. The existing transactions are linked, not added again.
  - **Paid or not:** *Months* lists every month of an installment as paid, unpaid, not billed yet or not recorded. Payments are recorded per card, so a card's payments and refunds settle its oldest charges first. Record every card payment to keep this right.
  - **Pay off early** records one purchase for the amount charged and releases the limit. Deleting an installment keeps its transactions. Deleting a recorded month does not bring it back.
- **Billing:** statements with minimum due, status (Upcoming, Due soon, Min paid, Overdue, Paid). "Record payment" also creates a Payment transaction, so balances stay correct.
- **Settings:** edit categories and labels, change PIN, download a full backup or restore one, export transactions as CSV, reset data.
- **Hide amounts:** the eye button (or *Settings > Appearance*) masks every amount on screen. The choice is stored in the browser under the `suite-hide` key, shared by every suite app on the same origin and synced across open tabs. Percentages, edit forms, exports and backups are not masked.
- English and Indonesian interface, light / dark / system theme.
- On phones: bottom navigation, and lists instead of wide tables. Transactions are grouped by month with the amount spent; tap one for its details, or use *Select* (or press and hold) to label several or export them as PDF. Sorting and filters are behind one *Filter* button.
- Personal use: one owner, unlocked with a 6-digit PIN. No usernames.

## Quick start

Requires **Node.js 22.13 or newer** (built-in `node:sqlite`). The app listens on http://localhost:4000; open it and choose a 6-digit PIN. From then on you only need the PIN to unlock the app.

On first sign-in you can click **Load sample data** to look around, then **Settings > Delete all my data** to start clean.

### Local (Node.js)

```bash
npm start            # or: node server.js
```

Example with other settings: `PORT=8080 HOST=0.0.0.0 node server.js`. To use a settings file: `cp .env.example .env`, edit it, then `node --env-file=.env server.js`.

### Windows

Double-click `start.bat`. It checks Node.js, starts the server and opens your browser (close the window to stop). Data is kept in the `data` folder next to the file.

### Docker

```bash
docker build -t kartukredit-tracker .
docker run -d --name kartu --init \
  -p 127.0.0.1:4000:4000 \
  -v kartu-data:/data \
  kartukredit-tracker
```

The database lives in the `/data` volume (`/data/tracker.db`).

## Configuration

Environment variables; all are optional. [`.env.example`](.env.example) lists them with their defaults.

| Variable | Default | Meaning |
|---|---|---|
| `PORT` | `4000` | Port to listen on |
| `HOST` | `127.0.0.1` (`0.0.0.0` in Docker) | Use `0.0.0.0` to allow other devices on your network |
| `DB_PATH` | `./data/tracker.db` (`/data/tracker.db` in Docker) | Location of the SQLite database file |
| `COOKIE_SECURE` | `1` | The session cookie is `Secure` (and HSTS is sent) unless this is `0` or `false`. Browsers accept Secure cookies on `http://localhost`; set `0` only for plain-http access from another device |
| `TRUST_PROXY` | `0` | Set to `1` behind one reverse proxy so PIN attempt limits use the real client address (`X-Forwarded-For`) |
| `ALLOWED_HOSTS` | _(empty)_ | Comma-separated extra host names the app answers to, e.g. `my.example.com`. Only `localhost`, `127.0.0.1` and `[::1]` are allowed by default; **required** for any other domain or IP (otherwise requests get `421 Unknown host`) |
| `APP_TZ` | `Asia/Jakarta` | Time zone that decides when a day starts for installment bills. The server's own zone (`TZ`, usually UTC in Docker) is not used for this |
| `HUB_URL` | _(unset)_ | Optional "Dashboard" link back to a hub page, shown in the sidebar, the phone top bar and the sign-in screen. A path such as `/` or an `http(s)://` URL. Unset hides the link |
| `BACKUP_DIR` | `<folder of DB_PATH>/backups` | Folder for automatic backups |
| `BACKUP_KEEP` | `14` | Number of automatic backups to keep |
| `BACKUP_INTERVAL_HOURS` | `24` | Hours between automatic backups; `0` turns them off |

When opening the app from another device by IP or name, add that host name to `ALLOWED_HOSTS` (and set `COOKIE_SECURE=0` if it is plain http), e.g. `HOST=0.0.0.0 ALLOWED_HOSTS=192.168.1.20 COOKIE_SECURE=0 node server.js`.

## Running behind a reverse proxy or a path prefix

Run it behind an HTTPS reverse proxy (Caddy, nginx, Cloudflare Tunnel) with `TRUST_PROXY=1` and your domain in `ALLOWED_HOSTS`. The proxy must pass the original `Host` header through (Caddy and nginx `proxy_set_header Host $host` do), because write requests are only accepted when their `Origin` matches that host.

All browser URLs (assets and API calls) are relative, so the app also works under a sub-path such as `https://example.com/kartu/`, as long as the proxy **strips the prefix** before forwarding and the page is opened with a trailing slash. Caddy example:

```
example.com {
  redir /kartu /kartu/ 308
  handle_path /kartu/* {
    reverse_proxy 127.0.0.1:4000
  }
}
```

with `ALLOWED_HOSTS=example.com TRUST_PROXY=1`, plus `HUB_URL=/` to show a link back to the page at the root.

Security notes: sign-in uses a 6-digit PIN only. The PIN is stored as a salted scrypt hash, and because a PIN is short, attempts are capped at 5 per address and 20 overall every 15 minutes. Sessions use HttpOnly, `SameSite=Strict` cookies, and all database queries are parameterized. Set your PIN right after the first start: until a PIN exists, whoever opens the app first can create it.

## Language

The interface is available in English (default) and Indonesian. The **EN / ID** button in the sidebar and on the sign-in screen switches it. The choice is stored in the browser under the `suite-lang` key, shared by every Ledger Suite app on the same origin and synced across open tabs; it is never guessed from the browser language. CSV headers and the PDF export follow the interface language. Wording follows [docs/i18n-glossary.md](docs/i18n-glossary.md).

## Backup and restore

**In the app:** *Settings > Data & backup > Download backup* saves everything (cards, shared limits, installments, categories, labels, transactions, statements) to one JSON file, `kartukredit-tracker-backup-YYYY-MM-DD.json`. *Restore from backup* replaces all data with the contents of such a file (up to 20 MB), on this or another server. The file is checked completely first; if anything in it is invalid, nothing changes. The PIN is never in the file and stays as it is.

**On the server:** everything is stored in one file, `data/tracker.db` (plus `tracker.db-wal` and `tracker.db-shm` while running).

- **Automatic:** the server writes a consistent copy of the database (`VACUUM INTO`, safe while running) to `data/backups/` every 24 hours and keeps the last 14 (see `BACKUP_*` above).
- **Restore a backup:** stop the server, then run `node restore.js data/backups/<file>.db`. It checks the file first and keeps the current database as `tracker.db.before-restore-<time>`. With Docker:

  ```bash
  docker stop kartu
  docker run --rm -v kartu-data:/data kartukredit-tracker node restore.js /data/backups/<file>.db
  docker start kartu
  ```

- **Manual copy:** stop the server and copy the `data` folder.

CSV (Settings) and PDF (Transactions) are one-way exports; they cannot be restored.

### Upgrading

Replace the files and keep your `data` folder; schema changes (for example the label, shared limit and installment tables) are applied automatically. They only add to the database, so going back to the previous release keeps working; it simply ignores shared limits and installments. While an older release runs, no months are recorded; they are added once you upgrade again, so do not record them by hand in between.

Upgrading from username and password sign-in: the app asks once for your old password and a new 6-digit PIN. After that only the PIN works. If the database has more than one account, the oldest one (the first created) becomes the owner. Other accounts can no longer sign in.

## Development

```bash
npm test
```

Runs an end-to-end API test (PIN setup and unlock, cards, transactions, labels, PDF export), the shared limit test, the installment test, the in-app backup and restore test, and the database backup/restore tests, all against throwaway databases.

[GitHub Actions](.github/workflows/ci.yml) runs on every push and pull request to `main`: a syntax check of every JavaScript file (`node --check`), the tests on the Node.js version in [`.nvmrc`](.nvmrc), and a Docker build for `linux/amd64` and `linux/arm64` (not pushed). [Dependabot](.github/dependabot.yml) proposes weekly npm, Docker and GitHub Actions updates.

### Files

- `start.bat` - Windows launcher: checks Node.js, starts the server and opens the browser
- `server.js` - HTTP server, API, authentication and SQLite schema (no dependencies)
- `backup.js`, `restore.js` - automatic backups and the restore command
- `pdf.js` - small built-in PDF writer used for the transaction export (no dependencies)
- `public/` - the web app (HTML, CSS, JavaScript, fonts, favicon and icons); `public/strings.js` holds the English and Indonesian texts, `public/update.js` offers a reload when a newer release is live (it compares build ids with `GET /api/version`)
- `test/` - API, shared limit, installment, in-app backup and restore, and database backup tests

### Changes in 1.4

- **Redesign:** sidebar layout, a dashboard with a balance overview and card visuals, recent activity, cleaner tables and dialogs, the self-hosted Geist font, bottom navigation on mobile, and a Light / Dark / System theme switch.
- **Security:** the session cookie is `SameSite=Strict`, CSV export neutralises spreadsheet formulas (CSV injection), security headers are stricter (`Permissions-Policy`, `COOP`/`CORP`, `object-src 'none'`, HSTS when the cookie is Secure), requests time out, only known file types are served, and the login throttle table is pruned.
- **Fixes:** impossible dates such as 2026-02-30 are rejected; malformed cookies, malformed URLs or a `null` JSON body return 400/401 instead of a server error; dialogs keep keyboard focus inside; and the app remembers the section in the URL after unlocking.

## License

MIT, as declared in `package.json` (no separate license file yet). The bundled Geist fonts are under the SIL Open Font License ([public/fonts/OFL.txt](public/fonts/OFL.txt)).
