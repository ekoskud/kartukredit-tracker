# Kartu Kredit Tracker

A self-hosted web app to track credit card bills and transactions in Indonesian Rupiah.
Server, database and login are included. There is nothing to install besides Node.js.

## Quick start

1. Install **Node.js 22.13 or newer** (https://nodejs.org).
2. **Windows:** double-click `start.bat`. It checks Node.js, starts the server and opens your browser.
   **Other systems:** in this folder run:

   ```
   node server.js
   ```
3. Open http://localhost:4000, and choose a 6-digit PIN. From then on, you only need the PIN to unlock the app.

On first sign-in you can click **Load sample data** to look around, then **Settings > Delete all my data** to start clean.

## What's new in 1.4

- **Redesign:** new sidebar layout, a dashboard with a balance overview and card visuals, recent activity, cleaner tables and dialogs, the self-hosted Geist font, bottom navigation on mobile, and a Light / Dark / System theme switch.
- **Security:** the session cookie is now `SameSite=Strict`, CSV export neutralises spreadsheet formulas (CSV injection), security headers are stricter (`Permissions-Policy`, `COOP`/`CORP`, `object-src 'none'`, HSTS when `COOKIE_SECURE=1`), requests time out, only known file types are served, and the login throttle table is pruned.
- **Fixes:** impossible dates such as 2026-02-30 are rejected; malformed cookies, malformed URLs or a `null` JSON body return 400/401 instead of a server error; dialogs keep keyboard focus inside; and the app remembers the section in the URL after unlocking.

## What it does

- **Dashboard:** limit, balance, available credit, utilization, spending this month, amount owed, due soon and overdue, spending by category.
- **Transactions:** add, edit, delete, search, filter by card or label.
  - **Sorting:** click any column heading (Date, Card, Description, Category, Type, Amount). Click again to reverse. Billing columns sort the same way.
  - **Payments filter:** *Outstanding (since last payment)* shows what was charged after each card's latest payment (cards with no payment show everything). Or pick a specific payment to see the activity between it and the next payment on that card. The bar shows the count and net amount.
  - **Labels:** like email labels, up to 3 per transaction. Five come ready (Personal, Work, Family, Reimbursable, Important). Pick them when adding or editing a transaction, or select several rows and use *Add label* / *Remove label*. Create your own (up to 20, 8 colors) in Settings.
  - **PDF export:** tick the rows you want (the header checkbox selects the page, and *Select all N matching* selects everything the current filter shows), then click *Export PDF*. The PDF is A4 landscape, follows your current sort order, shows label chips, and ends with a summary of purchases, fees, refunds, payments and the net change in balance.
- **Cards:** limit, statement closing day, payment due day, annual fee. Balances are calculated from transactions.
- **Billing:** statements with minimum due, status (Upcoming, Due soon, Min paid, Overdue, Paid). "Record payment" also creates a Payment transaction, so balances stay correct.
- **Settings:** edit categories and labels, change PIN, back up all transactions as CSV, reset data.
- Personal use: one owner, unlocked with a PIN. No usernames.

## Configuration (environment variables)

| Variable | Default | Meaning |
|---|---|---|
| `PORT` | `4000` | Port to listen on |
| `HOST` | `127.0.0.1` | Use `0.0.0.0` to allow other devices on your network |
| `DB_PATH` | `./data/tracker.db` | Location of the SQLite database file |
| `COOKIE_SECURE` | `0` | Set to `1` when serving over HTTPS |
| `TRUST_PROXY` | `0` | Set to `1` behind one reverse proxy so PIN attempt limits use the real client address (`X-Forwarded-For`) |
| `ALLOWED_HOSTS` | _(empty)_ | Comma-separated extra host names the app answers to, e.g. `my.example.com`. Only `localhost`, `127.0.0.1` and `[::1]` are allowed by default; **required** for any other domain or IP (otherwise requests get `421 Unknown host`) |
| `HUB_URL` | _(unset)_ | Optional "Dashboard" link back to a hub page, shown in the sidebar, the phone top bar and the sign-in screen. A path such as `/` or an `http(s)://` URL. Unset hides the link |

Example: `PORT=8080 HOST=0.0.0.0 node server.js`

When opening the app from another device or a domain, add that host name to `ALLOWED_HOSTS`, e.g. `HOST=0.0.0.0 ALLOWED_HOSTS=192.168.1.20 node server.js`.

## Your data

Everything is stored in one file, `data/tracker.db` (plus `tracker.db-wal` and `tracker.db-shm` while running).
**Back up** by stopping the server and copying the `data` folder, or use the CSV export for transactions.

## Putting it on the internet

Run it behind an HTTPS reverse proxy (Caddy, nginx, Cloudflare Tunnel) and set `COOKIE_SECURE=1`.
Sign-in uses a 6-digit PIN only. The PIN is stored as a salted scrypt hash, and because a PIN is short,
attempts are capped at 5 per address and 20 overall every 15 minutes. Sessions use HttpOnly cookies,
and all database queries are parameterized. Set your PIN right after the first start: until a PIN exists,
whoever opens the app first can create it.

Set `ALLOWED_HOSTS` to your domain. The proxy must pass the original `Host` header through (Caddy and nginx `proxy_set_header Host $host` do),
because write requests are only accepted when their `Origin` matches that host.

### Running under a path prefix

All browser URLs (assets and API calls) are relative, so the app also works under a sub-path such as
`https://example.com/kartu/`, as long as the proxy **strips the prefix** before forwarding and the page is opened with
a trailing slash. Caddy example:

```
example.com {
  redir /kartu /kartu/ 308
  handle_path /kartu/* {
    reverse_proxy 127.0.0.1:4000
  }
}
```

with `ALLOWED_HOSTS=example.com TRUST_PROXY=1 COOKIE_SECURE=1`, plus `HUB_URL=/` to show a link back to the page at the root.

## Tests

`npm test` runs an end-to-end API test (PIN setup and unlock, cards, transactions, labels, PDF export) against a throwaway database.

Upgrading from an earlier version: just replace the files and keep your `data` folder. The new label tables are added automatically and every existing account gets the five default labels.

Upgrading from username and password sign-in: the app asks once for your old password and a new 6-digit PIN. After that only the PIN works.
If the database has more than one account, the oldest one (the first created) becomes the owner. Other accounts can no longer sign in.

## Files

- `start.bat` - Windows launcher: checks Node.js, starts the server and opens the browser (close the window to stop)
- `server.js` - HTTP server, API, authentication and SQLite schema (no dependencies)
- `pdf.js` - small built-in PDF writer used for the transaction export (no dependencies)
- `public/` - the web app (HTML, CSS, JavaScript, fonts, favicon and icons). Geist fonts use the SIL Open Font License (`public/fonts/OFL.txt`).
- `test/api.test.js` - API tests
