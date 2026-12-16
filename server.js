'use strict';
/*
 * Kartu Kredit Tracker - self-hosted credit card tracker.
 * Zero dependencies: Node.js 22.13+ (built-in SQLite). Run: node server.js
 */
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { promisify } = require('node:util');
const { DatabaseSync } = require('node:sqlite');
const { transactionsPdf, pdfText } = require('./pdf');
const { scheduleBackups } = require('./backup');

const PORT = Number(process.env.PORT) || 4000;
const HOST = process.env.HOST || '127.0.0.1';
const DB_PATH = process.env.DB_PATH || path.join(__dirname, 'data', 'tracker.db');
// Browsers accept Secure cookies on http://localhost, so Secure is on unless explicitly disabled
// (needed only for plain-http access from another device).
const COOKIE_SECURE = !/^(0|false)$/i.test(process.env.COOKIE_SECURE || '');
// Unique per app: browsers do not separate localhost cookies by port, so a shared name would
// let another local app (e.g. Balance Sheet) overwrite this session.
const SESSION_COOKIE = 'kk_sid';
// Host allowlist blocks DNS rebinding (a foreign site resolving its name to 127.0.0.1).
const ALLOWED_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]',
  ...(process.env.ALLOWED_HOSTS || '').split(',').map((h) => h.trim().toLowerCase()).filter(Boolean)]);
// Set TRUST_PROXY=1 when running behind one reverse proxy so login throttling sees real client addresses.
const TRUST_PROXY = process.env.TRUST_PROXY === '1';
// Optional "back to dashboard" link target (e.g. / when this app runs under a hub at /kartu/).
// Only same-site paths and http(s) URLs are accepted; anything else is ignored.
const HUB_URL = (() => {
  const v = (process.env.HUB_URL || '').trim();
  if (!v) return '';
  if (v.startsWith('/') && !v.startsWith('//')) return v;
  try { if (/^https?:$/.test(new URL(v).protocol)) return v; } catch { /* invalid */ }
  console.warn('Ignoring HUB_URL: use a path starting with / or an http(s) URL.');
  return '';
})();
// Installments are billed by calendar date. Containers usually run in UTC, so "today" is always taken in the
// users' own time zone instead of the server's.
const APP_TZ = (() => {
  const v = (process.env.APP_TZ || '').trim() || 'Asia/Jakarta';
  try { new Intl.DateTimeFormat('en', { timeZone: v }); return v; } catch { /* invalid */ }
  console.warn('Ignoring APP_TZ: use a time zone name such as Asia/Jakarta.');
  return 'Asia/Jakarta';
})();
const SESSION_DAYS = 30;
const PUBLIC_DIR = path.join(__dirname, 'public');

const DEFAULT_CATEGORIES = ['Groceries', 'Dining', 'Transport', 'Fuel', 'Utilities', 'Housing', 'Shopping', 'Travel',
  'Entertainment', 'Health', 'Subscriptions', 'Education', 'Fees & Interest', 'Other'];
const TYPES = ['Purchase', 'Payment', 'Refund', 'Fee/Interest'];
const MAX_LABELS_PER_TX = 3;
const MAX_LABELS = 20;
const LABEL_COLORS = ['#2F5FD0', '#7B3FBF', '#1E7B4F', '#B26A00', '#B3261E', '#0F766E', '#B0307A', '#44546A'];
const MAX_TENOR = 120;
const BACKUP_APP = 'kartukredit-tracker';
const MAX_BACKUP_BYTES = 20 * 1024 * 1024;
const DEFAULT_LABELS = [['Personal', '#2F5FD0'], ['Work', '#7B3FBF'], ['Family', '#1E7B4F'], ['Reimbursable', '#B26A00'], ['Important', '#B3261E']];

/* ---------------- database ---------------- */
fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
const db = new DatabaseSync(DB_PATH);
db.exec(`
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT NOT NULL UNIQUE COLLATE NOCASE,
  salt TEXT NOT NULL,
  pass_hash TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS cards (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  issuer TEXT NOT NULL DEFAULT '',
  last4 TEXT NOT NULL DEFAULT '',
  credit_limit REAL NOT NULL DEFAULT 0,
  close_day INTEGER,
  due_day INTEGER,
  annual_fee REAL NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS categories (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  UNIQUE (user_id, name)
);
CREATE TABLE IF NOT EXISTS transactions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  card_id INTEGER NOT NULL REFERENCES cards(id) ON DELETE CASCADE,
  date TEXT NOT NULL,
  description TEXT NOT NULL,
  category TEXT NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('Purchase','Payment','Refund','Fee/Interest')),
  amount REAL NOT NULL CHECK (amount >= 0)
);
CREATE INDEX IF NOT EXISTS idx_tx_user_date ON transactions (user_id, date);
CREATE TABLE IF NOT EXISTS labels (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL COLLATE NOCASE,
  color TEXT NOT NULL,
  UNIQUE (user_id, name)
);
CREATE TABLE IF NOT EXISTS transaction_labels (
  transaction_id INTEGER NOT NULL REFERENCES transactions(id) ON DELETE CASCADE,
  label_id INTEGER NOT NULL REFERENCES labels(id) ON DELETE CASCADE,
  PRIMARY KEY (transaction_id, label_id)
);
CREATE TABLE IF NOT EXISTS statements (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  card_id INTEGER NOT NULL REFERENCES cards(id) ON DELETE CASCADE,
  stmt_date TEXT NOT NULL,
  due_date TEXT NOT NULL,
  stmt_balance REAL NOT NULL DEFAULT 0,
  min_due REAL NOT NULL DEFAULT 0,
  paid REAL NOT NULL DEFAULT 0,
  paid_date TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS limit_groups (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL COLLATE NOCASE,
  credit_limit REAL NOT NULL,
  UNIQUE (user_id, name)
);
`);

try { db.exec('ALTER TABLE users ADD COLUMN labels_seeded INTEGER NOT NULL DEFAULT 0'); } catch (e) { /* column already exists */ }
// pin_set = 0 marks accounts created before PIN login; their pass_hash still holds the old password until they choose a PIN.
try { db.exec('ALTER TABLE users ADD COLUMN pin_set INTEGER NOT NULL DEFAULT 0'); } catch (e) { /* column already exists */ }

// Cards in the same group share one credit limit; their own credit_limit is kept for when they leave.
try { db.exec('ALTER TABLE cards ADD COLUMN limit_group_id INTEGER REFERENCES limit_groups(id) ON DELETE SET NULL'); } catch (e) { /* column already exists */ }
// Bank installments: "billed" of "tenor" months are posted as Purchases, the next one on next_date. bill_day keeps the
// day of the month across short months (31 -> Feb 28 -> Mar 31). settled_date is set when the rest was paid off early.
db.exec(`
CREATE TABLE IF NOT EXISTS installments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  card_id INTEGER NOT NULL REFERENCES cards(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  category TEXT NOT NULL,
  amount REAL NOT NULL,
  tenor INTEGER NOT NULL,
  billed INTEGER NOT NULL DEFAULT 0,
  next_date TEXT NOT NULL,
  bill_day INTEGER NOT NULL,
  holds_limit INTEGER NOT NULL DEFAULT 1,
  settled_date TEXT NOT NULL DEFAULT ''
)`);
// installment_no is the month of the plan; it is NULL for a payoff.
try { db.exec('ALTER TABLE transactions ADD COLUMN installment_id INTEGER REFERENCES installments(id) ON DELETE SET NULL'); } catch (e) { /* column already exists */ }
try { db.exec('ALTER TABLE transactions ADD COLUMN installment_no INTEGER'); } catch (e) { /* column already exists */ }
// A month can never be posted twice.
db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_tx_installment ON transactions (installment_id, installment_no) WHERE installment_id IS NOT NULL AND installment_no IS NOT NULL');
// A release without groups may have deleted cards in the meantime and left groups without cards.
db.exec('DELETE FROM limit_groups WHERE NOT EXISTS (SELECT 1 FROM cards WHERE limit_group_id = limit_groups.id)');

function tx(fn) {
  db.exec('BEGIN');
  try { const r = fn(); db.exec('COMMIT'); return r; }
  catch (e) { db.exec('ROLLBACK'); throw e; }
}
// Prepared statements are cached: most queries run on every request.
const stmtCache = new Map();
const q = (sql) => {
  let s = stmtCache.get(sql);
  if (!s) { s = db.prepare(sql); stmtCache.set(sql, s); }
  return s;
};

/* ---------------- helpers ---------------- */
class HttpError extends Error { constructor(status, message) { super(message); this.status = status; } }
const bad = (m) => new HttpError(400, m);

function sendJson(res, status, obj, headers = {}) {
  const body = JSON.stringify(obj);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers });
  res.end(body);
}
// invalid: the error for a body that is not a JSON object.
function readBody(req, { max = 1_000_000, invalid = 'Invalid JSON' } = {}) {
  return new Promise((resolve, reject) => {
    let size = 0, done = false; const chunks = [];
    req.on('data', (c) => {
      if (done) return;
      size += c.length;
      if (size > max) { done = true; reject(new HttpError(413, 'Request too large')); req.resume(); } else chunks.push(c);
    });
    req.on('end', () => {
      if (done) return;
      if (!chunks.length) return resolve({});
      let v;
      try { v = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { return reject(bad('Invalid JSON')); }
      // Handlers read fields off the body, so only accept a plain JSON object (not null, arrays or primitives).
      if (!v || typeof v !== 'object' || Array.isArray(v)) return reject(bad(invalid));
      resolve(v);
    });
    req.on('error', reject);
  });
}
function parseCookies(h) {
  const out = {};
  (h || '').split(';').forEach((p) => {
    const i = p.indexOf('='); if (i <= 0) return;
    try { out[p.slice(0, i).trim()] = decodeURIComponent(p.slice(i + 1).trim()); } catch { /* ignore malformed cookie */ }
  });
  return out;
}
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');

function str(v, name, { max = 120, required = true } = {}) {
  if (v == null || v === '') { if (required) throw bad(`${name} is required`); return ''; }
  if (typeof v !== 'string') throw bad(`${name} must be text`);
  const s = v.trim();
  if (required && !s) throw bad(`${name} is required`);
  if (s.length > max) throw bad(`${name} is too long`);
  return s;
}
// Number() for untrusted JSON: objects and arrays are never numbers (and may throw when coerced).
const toNum = (v) => (v !== null && typeof v === 'object' ? NaN : Number(v));
function money(v, name, max = 1e13) {
  const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v;
  if (typeof n !== 'number' || !Number.isFinite(n) || n < 0 || n > max) throw bad(`${name} must be a positive number`);
  // Whole rupiah only, so stored amounts and sums stay exact (no float fractions).
  if (!Number.isInteger(n)) throw bad(`${name} must be a whole number of rupiah`);
  return n;
}
function dayOfMonth(v, name) {
  if (v === '' || v == null) return null;
  const n = toNum(v);
  if (!Number.isInteger(n) || n < 1 || n > 31) throw bad(`${name} must be between 1 and 31`);
  return n;
}
function date(v, name) {
  // Round-trip check: Date.parse accepts impossible days such as 2026-02-30 and silently rolls them over.
  const t = typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) ? Date.parse(v + 'T00:00:00Z') : NaN;
  if (Number.isNaN(t) || new Date(t).toISOString().slice(0, 10) !== v) throw bad(`${name} must be a valid date`);
  return v;
}
function whole(v, name, min, max) {
  if (!Number.isInteger(v) || v < min || v > max) throw bad(`${name} must be between ${min} and ${max}`);
  return v;
}
function ownCard(userId, id) {
  const c = q('SELECT id FROM cards WHERE id = ? AND user_id = ?').get(Number(id), userId);
  if (!c) throw bad('Choose one of your cards');
  return c.id;
}
function ownLimitGroup(userId, id) {
  if (!Number.isInteger(id) || !q('SELECT 1 FROM limit_groups WHERE id = ? AND user_id = ?').get(id, userId)) throw bad('Choose one of your shared limits');
  return id;
}
function dropEmptyLimitGroups(userId) {
  q('DELETE FROM limit_groups WHERE user_id = ? AND NOT EXISTS (SELECT 1 FROM cards WHERE limit_group_id = limit_groups.id)').run(userId);
}

function seedLabels(userId) {
  const ins = q('INSERT OR IGNORE INTO labels (user_id,name,color) VALUES (?,?,?)');
  DEFAULT_LABELS.forEach(([n, c]) => ins.run(userId, n, c));
  q('UPDATE users SET labels_seeded = 1 WHERE id = ?').run(userId);
}
function ensureLabels(userId) {
  const u = q('SELECT labels_seeded AS s FROM users WHERE id = ?').get(userId);
  if (u && !u.s) seedLabels(userId);
}
// resolve(id) returns the stored label id or throws; a restore passes its own to map ids from the file.
function labelIds(userId, arr, resolve = (id) => ownLabel(userId, id)) {
  if (arr == null) return [];
  if (!Array.isArray(arr)) throw bad('Labels must be a list');
  const ids = [...new Set(arr.map(toNum))];
  if (ids.length > MAX_LABELS_PER_TX) throw bad(`A transaction can have up to ${MAX_LABELS_PER_TX} labels`);
  return ids.map(resolve);
}
function ownLabel(userId, id) {
  if (!Number.isInteger(id) || !q('SELECT 1 FROM labels WHERE id = ? AND user_id = ?').get(id, userId)) throw bad('Choose your own labels');
  return id;
}
function setTxLabels(txId, ids) {
  q('DELETE FROM transaction_labels WHERE transaction_id = ?').run(txId);
  const ins = q('INSERT INTO transaction_labels (transaction_id,label_id) VALUES (?,?)');
  ids.forEach((l) => ins.run(txId, l));
}
function labelMap(userId) {
  const map = {};
  q('SELECT tl.transaction_id AS t, tl.label_id AS l FROM transaction_labels tl JOIN transactions x ON x.id = tl.transaction_id WHERE x.user_id = ? ORDER BY tl.label_id').all(userId)
    .forEach((r) => { (map[r.t] = map[r.t] || []).push(r.l); });
  return map;
}

/* record validators, shared by the create/update endpoints and restore; each returns column values in insert order */
function cardValues(b) {
  const last4 = str(b.last4, 'Last 4 digits', { max: 4, required: false });
  if (last4 && !/^\d{1,4}$/.test(last4)) throw bad('Last 4 digits must be numbers');
  return [str(b.name, 'Card name'), str(b.issuer, 'Issuer', { required: false }), last4, money(b.limit ?? 0, 'Credit limit'),
    dayOfMonth(b.closeDay, 'Closing day'), dayOfMonth(b.dueDay, 'Due day'), money(b.fee ?? 0, 'Annual fee')];
}
function txValues(b, resolveCard) {
  if (!TYPES.includes(b.type)) throw bad('Choose a valid type');
  const amount = money(b.amount, 'Amount');
  if (amount <= 0) throw bad('Amount must be more than zero');
  return [resolveCard(b.cardId), date(b.date, 'Date'), str(b.desc, 'Description', { max: 200 }), str(b.cat, 'Category', { max: 60 }), b.type, amount];
}
function stmtValues(b, resolveCard) {
  const stmtDate = date(b.stmtDate, 'Statement date'), dueDate = date(b.dueDate, 'Due date');
  if (dueDate < stmtDate) throw bad('The due date cannot be before the statement date');
  const stmtBal = money(b.stmtBal, 'Statement balance'), minDue = money(b.minDue ?? 0, 'Minimum due');
  if (minDue > stmtBal) throw bad('Minimum due cannot be more than the statement balance');
  return [resolveCard(b.cardId), stmtDate, dueDate, stmtBal, minDue];
}
function labelValues(b) {
  const name = str(b.name, 'Label name', { max: 24 });
  if (!LABEL_COLORS.includes(b.color)) throw bad('Choose one of the label colors');
  return [name, b.color];
}
function limitGroupValues(b) {
  const name = str(b.name, 'Shared limit name', { max: 40 }), limit = money(b.limit, 'Shared limit');
  if (limit <= 0) throw bad('Shared limit must be more than zero');
  return [name, limit];
}
function installmentValues(b, resolveCard) {
  const amount = money(b.amount, 'Monthly amount');
  if (amount <= 0) throw bad('Monthly amount must be more than zero');
  const nextDate = date(b.nextDate, 'Next billing date');
  if (nextDate < '2000-01-01') throw bad('Next billing date must be a valid date');
  if (b.holdsLimit !== undefined && typeof b.holdsLimit !== 'boolean') throw bad('The credit limit setting must be on or off');
  // 190 leaves room for the " 120/120" added to each transaction.
  return [resolveCard(b.cardId), str(b.name, 'Installment name', { max: 190 }), str(b.cat, 'Category', { max: 40 }), amount,
    whole(b.tenor, 'Number of months', 2, MAX_TENOR), nextDate, b.holdsLimit === false ? 0 : 1];
}
const categoryName = (b) => str(b.name, 'Category', { max: 40 });

/* row mappers (API names match the front end) */
const mapCard = (r) => ({ id: r.id, name: r.name, issuer: r.issuer, last4: r.last4, limit: r.credit_limit, closeDay: r.close_day, dueDay: r.due_day, fee: r.annual_fee, limitGroupId: r.limit_group_id });
const mapLimitGroup = (r) => ({ id: r.id, name: r.name, limit: r.credit_limit });
const mapTx = (r) => ({ id: r.id, cardId: r.card_id, date: r.date, desc: r.description, cat: r.category, type: r.type, amount: r.amount,
  ...(r.installment_id === null ? {} : { installmentId: r.installment_id, installmentNo: r.installment_no }) });
const mapInstallment = (r) => ({ id: r.id, cardId: r.card_id, name: r.name, cat: r.category, amount: r.amount, tenor: r.tenor, billed: r.billed,
  nextDate: r.next_date, billDay: r.bill_day, holdsLimit: !!r.holds_limit, settledDate: r.settled_date });
const mapStmt = (r) => ({ id: r.id, cardId: r.card_id, stmtDate: r.stmt_date, dueDate: r.due_date, stmtBal: r.stmt_balance, minDue: r.min_due, paid: r.paid, paidDate: r.paid_date });

/* ---------------- auth ---------------- */
const scrypt = promisify(crypto.scrypt);
// Async scrypt keeps the event loop free while a PIN is being hashed.
async function hashSecret(password, salt) {
  return (await scrypt(password, salt, 64)).toString('hex');
}
const PIN_RE = /^\d{6}$/;
function validPin(pin, label) {
  if (typeof pin !== 'string' || !PIN_RE.test(pin)) throw bad(label + ' must be exactly 6 digits');
  return pin;
}
async function checkSecret(user, password) {
  const a = Buffer.from(await hashSecret(password, user.salt), 'hex');
  const b = Buffer.from(user.pass_hash, 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
function sessionCookie(value, maxAge) {
  // Strict: the session cookie is only ever needed for same-site fetches made by the app itself.
  return `${SESSION_COOKIE}=${value}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${maxAge}${COOKIE_SECURE ? '; Secure' : ''}`;
}
function startSession(userId) {
  const token = crypto.randomBytes(32).toString('hex');
  const expires = Date.now() + SESSION_DAYS * 864e5;
  q('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?,?,?)').run(sha(token), userId, expires);
  return sessionCookie(token, SESSION_DAYS * 86400);
}
function currentUser(req) {
  const token = parseCookies(req.headers.cookie)[SESSION_COOKIE];
  if (!token || !/^[0-9a-f]{64}$/.test(token)) return null;
  const row = q(`SELECT u.id, u.username, u.pin_set, s.expires_at FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ?`).get(sha(token));
  if (!row || row.id !== owner().id) return null;
  if (row.expires_at < Date.now()) { q('DELETE FROM sessions WHERE token_hash = ?').run(sha(token)); return null; }
  return { id: row.id, username: row.username, needsPin: !row.pin_set, tokenHash: sha(token) };
}
const attempts = new Map();
function throttle(key, max = 10) {
  const now = Date.now();
  const list = (attempts.get(key) || []).filter((t) => now - t < 15 * 60e3);
  if (list.length >= max) throw new HttpError(429, 'Too many attempts. Try again in a few minutes.');
  list.push(now); attempts.set(key, list);
}
function clearThrottle(key) { attempts.delete(key); }
// Personal use: the app has one owner account (the oldest user row), unlocked by PIN alone.
function owner() { return q('SELECT * FROM users ORDER BY id LIMIT 1').get(); }
function authStatus() { const o = owner(); return !o ? 'create' : o.pin_set ? 'pin' : 'migrate'; }
function clientIp(req) {
  if (TRUST_PROXY) {
    const xff = String(req.headers['x-forwarded-for'] || '').split(',').map((s) => s.trim()).filter(Boolean);
    if (xff.length) return xff[xff.length - 1]; // the address our single trusted proxy saw
  }
  return req.socket.remoteAddress || 'unknown';
}
// A 6-digit PIN is guessable: cap wrong tries per address and overall.
function loginThrottle(req) { throttle('login:' + clientIp(req), 5); throttle('login-all', 20); }
function clearLoginThrottle(req) { clearThrottle('login:' + clientIp(req)); clearThrottle('login-all'); }
setInterval(() => { q('DELETE FROM sessions WHERE expires_at < ?').run(Date.now()); }, 6 * 3600e3).unref();
// Drop stale throttle entries so the map cannot grow without bound.
setInterval(() => {
  const now = Date.now();
  for (const [k, list] of attempts) if (!list.some((t) => now - t < 15 * 60e3)) attempts.delete(k);
}, 5 * 60e3).unref();

/* ---------------- installments ---------------- */
// Today as YYYY-MM-DD in APP_TZ.
function today() {
  const p = {};
  for (const x of new Intl.DateTimeFormat('en', { timeZone: APP_TZ, calendar: 'gregory', numberingSystem: 'latn', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date())) p[x.type] = x.value;
  return `${p.year}-${p.month}-${p.day}`;
}
// The given day in the month of an ISO date, or the last day of a shorter month.
function onDay(iso, day) {
  const last = new Date(Date.UTC(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)), 0)).getUTCDate();
  return iso.slice(0, 8) + String(Math.min(day, last)).padStart(2, '0');
}
function nextMonth(iso, day) {
  const y = Number(iso.slice(0, 4)), m = Number(iso.slice(5, 7));
  return onDay(`${m === 12 ? y + 1 : y}-${String(m === 12 ? 1 : m + 1).padStart(2, '0')}-01`, day);
}
// The month number k of a description that ends in " k/n", or null.
function monthOf(desc) {
  const m = desc.trim().match(/\S\s+(\d{1,3})\/(\d{1,3})$/), k = m ? Number(m[1]) : 0, n = m ? Number(m[2]) : 0;
  return k >= 1 && k <= n && n >= 2 ? k : null;
}
// Adds a Purchase of a plan with the labels of the plan's latest month. Call inside tx().
function postInstallment(r, { no, date: d, desc, amount }) {
  const prev = q('SELECT id FROM transactions WHERE installment_id = ? AND installment_no IS NOT NULL ORDER BY installment_no DESC LIMIT 1').get(r.id);
  const id = Number(q('INSERT INTO transactions (user_id,card_id,date,description,category,type,amount,installment_id,installment_no) VALUES (?,?,?,?,?,?,?,?,?)')
    .run(r.user_id, r.card_id, d, desc, r.category, 'Purchase', amount, r.id, no).lastInsertRowid);
  if (prev) setTxLabels(id, q('SELECT label_id FROM transaction_labels WHERE transaction_id = ?').all(prev.id).map((x) => x.label_id));
}
const DUE = "FROM installments WHERE user_id = ? AND settled_date = '' AND billed < tenor AND next_date <= ?";
// Posts every month that is due, including missed ones. "billed" moves on with each post, so a month that the user
// deletes later does not come back. Call inside tx().
function postDue(userId) {
  const now = today();
  for (const r of q(`SELECT * ${DUE} ORDER BY next_date, id`).all(userId, now)) {
    let { billed, next_date: next } = r;
    while (billed < r.tenor && next <= now) {
      billed++;
      postInstallment(r, { no: billed, date: next, desc: `${r.name} ${billed}/${r.tenor}`, amount: r.amount });
      next = nextMonth(next, r.bill_day);
    }
    q('UPDATE installments SET billed = ?, next_date = ? WHERE id = ?').run(billed, next, r.id);
  }
}
// There is no scheduler: reads that show or export transactions call this first.
function catchUp(userId) {
  if (q(`SELECT 1 ${DUE} LIMIT 1`).get(userId, today())) tx(() => postDue(userId));
}
// Ids of the installment transactions that are paid. Payments are recorded per card, not per month, so a card's credits
// settle its charges oldest first. rows: all transactions of a user, newest first (by date, then id).
function paidInstallments(rows) {
  const left = new Map(), paid = new Set(); // left: per card with installments, the credits not used up yet
  for (const r of rows) if (r.installment_id !== null) left.set(r.card_id, 0);
  if (!left.size) return paid;
  const isCharge = (r) => r.type === 'Purchase' || r.type === 'Fee/Interest';
  for (const r of rows) if (left.has(r.card_id) && !isCharge(r)) left.set(r.card_id, left.get(r.card_id) + r.amount);
  for (let i = rows.length - 1; i >= 0; i--) {
    const r = rows[i];
    if (!left.has(r.card_id)) continue;
    if (isCharge(r)) left.set(r.card_id, left.get(r.card_id) - r.amount);
    // Amounts are whole rupiah; the margin covers fractions stored by old versions.
    if (r.installment_id !== null && (!isCharge(r) || left.get(r.card_id) > -0.01)) paid.add(r.id);
  }
  return paid;
}
function ensureCategory(userId, name) {
  if (!q('SELECT 1 FROM categories WHERE user_id = ? AND name = ? COLLATE NOCASE').get(userId, name)) q('INSERT INTO categories (user_id,name) VALUES (?,?)').run(userId, name);
}

/* ---------------- sample data ---------------- */
function isoOffset(n) {
  const d = new Date(); d.setDate(d.getDate() + n);
  const p = (x) => String(x).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}
function loadSample(userId) {
  tx(() => {
    const addCard = q('INSERT INTO cards (user_id,name,issuer,last4,credit_limit,close_day,due_day,annual_fee) VALUES (?,?,?,?,?,?,?,?)');
    const a = Number(addCard.run(userId, 'BCA Visa Everyday', 'BCA', '1234', 50000000, 25, 15, 0).lastInsertRowid);
    const b = Number(addCard.run(userId, 'Mandiri Platinum', 'Mandiri', '5678', 30000000, 20, 10, 300000).lastInsertRowid);
    ensureLabels(userId);
    const lid = {};
    q('SELECT id, name FROM labels WHERE user_id = ?').all(userId).forEach((r) => { lid[r.name] = r.id; });
    const addTx = q('INSERT INTO transactions (user_id,card_id,date,description,category,type,amount) VALUES (?,?,?,?,?,?,?)');
    [[-2, a, 'Superindo', 'Groceries', 'Purchase', 485000, ['Family']], [-3, a, 'Warung Sate Pak Eko', 'Dining', 'Purchase', 162000, ['Personal']],
     [-4, a, 'Pertamax', 'Fuel', 'Purchase', 300000, ['Work', 'Reimbursable']], [-6, b, 'Tiket kereta Bandung-Jakarta', 'Transport', 'Purchase', 240000, ['Work', 'Reimbursable']],
     [-8, a, 'Netflix', 'Subscriptions', 'Purchase', 186000, ['Personal']], [-9, b, 'Tokopedia', 'Shopping', 'Purchase', 1250000, ['Family']],
     [-11, a, 'PLN token listrik', 'Utilities', 'Purchase', 500000, ['Family', 'Important']], [-12, b, 'Refund Tokopedia', 'Shopping', 'Refund', 150000],
     [-14, b, 'Hotel Yogyakarta', 'Travel', 'Purchase', 2100000, ['Work']], [-18, a, 'Pembayaran tagihan', 'Other', 'Payment', 2000000, ['Important']],
     [-19, b, 'Bunga bulanan', 'Fees & Interest', 'Fee/Interest', 215000]]
      .forEach(([d, c, desc, cat, t, amt, lbls]) => {
        const id = Number(addTx.run(userId, c, isoOffset(d), desc, cat, t, amt).lastInsertRowid);
        setTxLabels(id, (lbls || []).map((n) => lid[n]).filter(Boolean));
      });
    const addS = q('INSERT INTO statements (user_id,card_id,stmt_date,due_date,stmt_balance,min_due,paid,paid_date) VALUES (?,?,?,?,?,?,?,?)');
    addS.run(userId, a, isoOffset(-20), isoOffset(3), 3500000, 175000, 0, '');
    addS.run(userId, b, isoOffset(-15), isoOffset(9), 4800000, 240000, 240000, isoOffset(-2));
  });
}

/* ---------------- full backup & restore ---------------- */
const NOT_BACKUP = 'This file is not a Kartu Kredit Tracker backup.';
// Everything the user entered, in id order. Ids only link records inside the file; restore assigns new ones.
function backupData(userId) {
  ensureLabels(userId);
  catchUp(userId);
  const lmap = labelMap(userId);
  const all = (table) => q(`SELECT * FROM ${table} WHERE user_id = ? ORDER BY id`).all(userId);
  return {
    cards: all('cards').map(mapCard),
    categories: all('categories').map((r) => ({ name: r.name })),
    labels: all('labels').map((r) => ({ id: r.id, name: r.name, color: r.color })),
    transactions: all('transactions').map((r) => ({ ...mapTx(r), labels: lmap[r.id] || [] })),
    statements: all('statements').map(mapStmt),
    limitGroups: all('limit_groups').map(mapLimitGroup),
    installments: all('installments').map(mapInstallment),
  };
}
// Checks a whole backup with the same rules as normal edits, without touching the database.
// Card, label and shared limit references become positions in the returned lists.
function readBackup(b) {
  const d = b.data;
  if (b.app !== BACKUP_APP || b.version !== 1 || !d || typeof d !== 'object' || Array.isArray(d)) throw bad(NOT_BACKUP);
  for (const k of ['cards', 'categories', 'labels', 'transactions', 'statements']) if (!Array.isArray(d[k])) throw bad(NOT_BACKUP);
  const groups = d.limitGroups === undefined ? [] : d.limitGroups; // not in files made before shared limits existed
  const plans = d.installments === undefined ? [] : d.installments; // not in files made before installments existed
  if (!Array.isArray(groups) || !Array.isArray(plans)) throw bad(NOT_BACKUP);
  const each = (list, kind, fn) => list.map((r, i) => {
    if (!r || typeof r !== 'object' || Array.isArray(r)) throw bad(`${kind} ${i + 1} in the backup is not valid.`);
    try { return fn(r, i); } catch (e) {
      if (e instanceof HttpError) throw bad(`${kind} ${i + 1} in the backup: ${e.message}`);
      throw e;
    }
  });
  const register = (map, id, i) => {
    if (!Number.isSafeInteger(id)) throw bad('ID is not valid');
    if (map.has(id)) throw bad('ID is used more than once');
    map.set(id, i);
  };
  const resolver = (map, message) => (id) => { if (!map.has(id)) throw bad(message); return map.get(id); };
  // Same comparison as SQLite NOCASE: only ASCII letters are folded.
  const unique = (seen, name, message) => {
    const key = name.toWellFormed().replace(/[A-Z]/g, (c) => c.toLowerCase());
    if (seen.has(key)) throw bad(message);
    seen.add(key);
  };
  const cardPos = new Map(), labelPos = new Map(), catNames = new Set(), labelNames = new Set();
  const cardOf = resolver(cardPos, 'Card is not in the backup'), labelOf = resolver(labelPos, 'Label is not in the backup');
  const groupPos = new Map(), groupNames = new Set(), groupOf = resolver(groupPos, 'Shared limit is not in the backup');
  const limitGroups = each(groups, 'Shared limit', (r, i) => {
    register(groupPos, r.id, i);
    const v = limitGroupValues(r);
    unique(groupNames, v[0], 'A shared limit with that name already exists');
    // One card is fine: deleting cards can leave a group with a single card, but never with none.
    if (!d.cards.some((c) => c && c.limitGroupId === r.id)) throw bad('No card in the backup uses this shared limit');
    return v;
  });
  const cards = each(d.cards, 'Card', (r, i) => { register(cardPos, r.id, i); return { v: cardValues(r), group: r.limitGroupId == null ? null : groupOf(r.limitGroupId) }; });
  const planPos = new Map(), planOf = resolver(planPos, 'Installment is not in the backup'), months = new Set();
  const installments = each(plans, 'Installment', (r, i) => {
    register(planPos, r.id, i);
    const v = installmentValues(r, cardOf), [, , , , tenor, nextDate] = v;
    const day = dayOfMonth(r.billDay, 'Billing day') ?? Number(nextDate.slice(8));
    if (onDay(nextDate, day) !== nextDate) throw bad('Billing day does not match the next billing date');
    return [...v, whole(r.billed, 'Months already billed', 0, tenor), day, r.settledDate == null || r.settledDate === '' ? '' : date(r.settledDate, 'Payoff date')];
  });
  // [position of the plan, month] or [null, null]; a payoff has a plan but no month.
  const planLink = (r) => {
    const no = r.installmentNo ?? null;
    if (r.installmentId == null && no === null) return [null, null];
    const plan = planOf(r.installmentId);
    if (no === null) return [plan, null];
    whole(no, 'Installment month', 1, plans[plan].tenor);
    if (no > plans[plan].billed) throw bad('Installment month is not billed yet');
    if (months.has(plan + '/' + no)) throw bad('Installment month is used more than once');
    months.add(plan + '/' + no);
    return [plan, no];
  };
  return {
    limitGroups, cards, installments,
    categories: each(d.categories, 'Category', (r) => { const n = categoryName(r); unique(catNames, n, 'That category already exists'); return n; }),
    labels: each(d.labels, 'Label', (r, i) => {
      if (i >= MAX_LABELS) throw bad(`You can have up to ${MAX_LABELS} labels`);
      register(labelPos, r.id, i);
      const v = labelValues(r);
      unique(labelNames, v[0], 'That label already exists');
      return v;
    }),
    transactions: each(d.transactions, 'Transaction', (r) => ({ v: txValues(r, cardOf), labels: labelIds(null, r.labels, labelOf), plan: planLink(r) })),
    // Payments add up over time, so the paid total may exceed the limit for a single amount.
    statements: each(d.statements, 'Statement', (r) => [...stmtValues(r, cardOf),
      money(r.paid, 'Paid amount', Number.MAX_SAFE_INTEGER), r.paidDate === '' ? '' : date(r.paidDate, 'Payment date')]),
  };
}
// Replaces all user data in one transaction. PIN and sessions are left alone.
function restoreBackup(userId, data) {
  const insert = (sql, values) => Number(q(sql).run(userId, ...values).lastInsertRowid);
  try {
    tx(() => {
      for (const table of ['cards', 'limit_groups', 'categories', 'labels']) q(`DELETE FROM ${table} WHERE user_id = ?`).run(userId); // cards cascade to transactions, statements and installments
      const groups = data.limitGroups.map((v) => insert('INSERT INTO limit_groups (user_id,name,credit_limit) VALUES (?,?,?)', v));
      const cards = data.cards.map(({ v, group }) => insert('INSERT INTO cards (user_id,name,issuer,last4,credit_limit,close_day,due_day,annual_fee,limit_group_id) VALUES (?,?,?,?,?,?,?,?,?)', [...v, group === null ? null : groups[group]]));
      data.categories.forEach((n) => insert('INSERT INTO categories (user_id,name) VALUES (?,?)', [n]));
      const labels = data.labels.map((v) => insert('INSERT INTO labels (user_id,name,color) VALUES (?,?,?)', v));
      const plans = data.installments.map(([card, ...rest]) => insert('INSERT INTO installments (user_id,card_id,name,category,amount,tenor,next_date,holds_limit,billed,bill_day,settled_date) VALUES (?,?,?,?,?,?,?,?,?,?,?)', [cards[card], ...rest]));
      for (const { v: [card, ...rest], labels: ls, plan: [plan, no] } of data.transactions) {
        const id = insert('INSERT INTO transactions (user_id,card_id,date,description,category,type,amount,installment_id,installment_no) VALUES (?,?,?,?,?,?,?,?,?)', [cards[card], ...rest, plan === null ? null : plans[plan], no]);
        if (ls.length) setTxLabels(id, ls.map((l) => labels[l]));
      }
      // The matching Payment transactions are already in the backup, so "paid" is stored as is.
      for (const [card, ...rest] of data.statements) insert('INSERT INTO statements (user_id,card_id,stmt_date,due_date,stmt_balance,min_due,paid,paid_date) VALUES (?,?,?,?,?,?,?,?)', [cards[card], ...rest]);
      // A backup without labels must stay without labels.
      q('UPDATE users SET labels_seeded = 1 WHERE id = ?').run(userId);
    });
  } catch (e) {
    if ((e.errcode & 0xff) === 19) throw bad(NOT_BACKUP); // SQLITE_CONSTRAINT: bad input that only the schema caught
    throw e;
  }
}

/* ---------------- API ---------------- */
function csvEscape(v) {
  let s = String(v ?? '');
  // Neutralise spreadsheet formulas (CSV injection) in text cells.
  if (typeof v === 'string' && /^[=+\-@\t\r]/.test(s)) s = "'" + s;
  return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}

async function handleApi(req, res, url) {
  const method = req.method;
  const p = url.pathname;
  const mutating = method !== 'GET' && method !== 'HEAD';
  if (mutating && req.headers['x-requested-with'] !== 'fetch') throw new HttpError(403, 'Forbidden');
  // SameSite treats every localhost port as the same site, so writes must come from this exact origin.
  if (mutating && req.headers.origin) {
    let ok = false;
    try { ok = new URL(req.headers.origin).host === req.headers.host; } catch { ok = false; }
    if (!ok) throw new HttpError(403, 'Cross-site request blocked');
  }

  if (method === 'GET' && p === '/api/health') return sendJson(res, 200, { ok: true });

  if (method === 'GET' && p === '/api/version') return sendJson(res, 200, { build: INDEX.build });

  if (method === 'GET' && p === '/api/config') return sendJson(res, 200, { auth: authStatus(), ...(HUB_URL ? { hubUrl: HUB_URL } : {}) });

  if (p === '/api/auth/setup' && method === 'POST') {
    const b = await readBody(req);
    loginThrottle(req);
    const pin = validPin(b.pin, 'PIN');
    const o = owner();
    if (!o) {
      // First run: create the single owner account.
      const salt = crypto.randomBytes(16).toString('hex');
      const hash = await hashSecret(pin, salt);
      const id = tx(() => {
        if (owner()) throw new HttpError(409, 'A PIN is already set');
        const uid = Number(q('INSERT INTO users (username, salt, pass_hash, pin_set) VALUES (?,?,?,1)').run('owner', salt, hash).lastInsertRowid);
        const ins = q('INSERT INTO categories (user_id, name) VALUES (?,?)');
        DEFAULT_CATEGORIES.forEach((c) => ins.run(uid, c));
        seedLabels(uid);
        return uid;
      });
      clearLoginThrottle(req);
      return sendJson(res, 201, { ok: true }, { 'Set-Cookie': startSession(id) });
    }
    if (o.pin_set) throw new HttpError(409, 'A PIN is already set');
    // Upgrade from password sign-in: prove ownership with the old password once.
    if (typeof b.current !== 'string' || b.current.length > 200 || !(await checkSecret(o, b.current))) throw new HttpError(401, 'Old password is wrong');
    const salt = crypto.randomBytes(16).toString('hex');
    q('UPDATE users SET salt = ?, pass_hash = ?, pin_set = 1 WHERE id = ?').run(salt, await hashSecret(pin, salt), o.id);
    q('DELETE FROM sessions WHERE user_id = ?').run(o.id);
    clearLoginThrottle(req);
    return sendJson(res, 200, { ok: true }, { 'Set-Cookie': startSession(o.id) });
  }
  if (p === '/api/auth/login' && method === 'POST') {
    const b = await readBody(req);
    loginThrottle(req);
    const o = owner();
    if (!o || !o.pin_set) throw new HttpError(409, 'Set up your PIN first');
    if (typeof b.pin !== 'string' || !PIN_RE.test(b.pin) || !(await checkSecret(o, b.pin))) throw new HttpError(401, 'Wrong PIN');
    clearLoginThrottle(req);
    return sendJson(res, 200, { ok: true }, { 'Set-Cookie': startSession(o.id) });
  }

  const user = currentUser(req);
  if (!user) throw new HttpError(401, 'Please sign in');

  if (p === '/api/auth/logout' && method === 'POST') {
    q('DELETE FROM sessions WHERE token_hash = ?').run(user.tokenHash);
    return sendJson(res, 200, { ok: true }, { 'Set-Cookie': sessionCookie('', 0) });
  }
  if (p === '/api/auth/pin' && method === 'POST') {
    const b = await readBody(req);
    throttle('pin:' + user.id, 10);
    const row = q('SELECT * FROM users WHERE id = ?').get(user.id);
    const label = row.pin_set ? 'Current PIN' : 'Current password';
    if (typeof b.current !== 'string' || b.current.length > 200 || !(await checkSecret(row, b.current))) throw new HttpError(403, label + ' is wrong');
    const next = validPin(b.next, 'New PIN');
    clearThrottle('pin:' + user.id);
    const salt = crypto.randomBytes(16).toString('hex');
    q('UPDATE users SET salt = ?, pass_hash = ?, pin_set = 1 WHERE id = ?').run(salt, await hashSecret(next, salt), user.id);
    q('DELETE FROM sessions WHERE user_id = ? AND token_hash != ?').run(user.id, user.tokenHash);
    return sendJson(res, 200, { ok: true });
  }

  if (p === '/api/data' && method === 'GET') {
    ensureLabels(user.id);
    catchUp(user.id);
    const lmap = labelMap(user.id);
    const txs = q('SELECT * FROM transactions WHERE user_id = ? ORDER BY date DESC, id DESC').all(user.id), paid = paidInstallments(txs);
    return sendJson(res, 200, {
      labels: q('SELECT id, name, color FROM labels WHERE user_id = ? ORDER BY id').all(user.id).map((r) => ({ id: r.id, name: r.name, color: r.color })),
      user: { username: user.username, needsPin: user.needsPin },
      cards: q('SELECT * FROM cards WHERE user_id = ? ORDER BY id').all(user.id).map(mapCard),
      limitGroups: q('SELECT * FROM limit_groups WHERE user_id = ? ORDER BY id').all(user.id).map(mapLimitGroup),
      installments: q('SELECT * FROM installments WHERE user_id = ? ORDER BY id').all(user.id).map(mapInstallment),
      categories: q('SELECT id, name FROM categories WHERE user_id = ? ORDER BY id').all(user.id).map((r) => ({ id: r.id, name: r.name })),
      transactions: txs.map((r) => ({ ...mapTx(r), ...(r.installment_id === null ? {} : { paid: paid.has(r.id) }), labels: lmap[r.id] || [] })),
      statements: q('SELECT * FROM statements WHERE user_id = ? ORDER BY due_date DESC, id DESC').all(user.id).map(mapStmt),
    });
  }

  if (p === '/api/export.csv' && method === 'GET') {
    catchUp(user.id);
    const rows = q(`SELECT t.date, c.name AS card, t.description, t.category, t.type, t.amount,
        (SELECT GROUP_CONCAT(l.name, '; ') FROM transaction_labels tl JOIN labels l ON l.id = tl.label_id WHERE tl.transaction_id = t.id) AS labels
      FROM transactions t JOIN cards c ON c.id = t.card_id WHERE t.user_id = ? ORDER BY t.date, t.id`).all(user.id);
    // Optional ?lang=id translates the header row; data values (types, categories) are exported as stored.
    const head = url.searchParams.get('lang') === 'id'
      ? ['Tanggal', 'Kartu', 'Keterangan', 'Kategori', 'Label', 'Jenis', 'Jumlah (Rp)']
      : ['Date', 'Card', 'Description', 'Category', 'Labels', 'Type', 'Amount (Rp)'];
    const lines = [head.join(',')]
      .concat(rows.map((r) => [r.date, r.card, r.description, r.category, r.labels || '', r.type, r.amount].map(csvEscape).join(',')));
    res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="transaksi-kartu-kredit.csv"', 'Cache-Control': 'no-store' });
    return res.end('﻿' + lines.join('\n'));
  }

  if (p === '/api/export/backup.json' && method === 'GET') {
    const body = JSON.stringify({ app: BACKUP_APP, version: 1, exported: new Date().toISOString(), data: backupData(user.id) }, null, 2);
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Disposition': `attachment; filename="${BACKUP_APP}-backup-${isoOffset(0)}.json"`, 'Cache-Control': 'no-store' });
    return res.end(body);
  }
  if (p === '/api/import' && method === 'POST') {
    restoreBackup(user.id, readBackup(await readBody(req, { max: MAX_BACKUP_BYTES, invalid: NOT_BACKUP })));
    return sendJson(res, 200, { ok: true });
  }

  if (p === '/api/export.pdf' && method === 'POST') {
    const b = await readBody(req);
    if (!Array.isArray(b.ids) || !b.ids.length) throw bad('Select at least one transaction');
    if (b.ids.length > 5000) throw bad('Select up to 5000 transactions at a time');
    const ids = [...new Set(b.ids.map(Number))].filter((n) => Number.isInteger(n));
    const found = new Map();
    for (let i = 0; i < ids.length; i += 500) {
      const chunk = ids.slice(i, i + 500);
      q(`SELECT t.*, c.name AS card FROM transactions t JOIN cards c ON c.id = t.card_id WHERE t.user_id = ? AND t.id IN (${chunk.map(() => '?').join(',')})`)
        .all(user.id, ...chunk).forEach((r) => found.set(r.id, r));
    }
    const lmap = labelMap(user.id);
    const lbl = new Map(q('SELECT id, name, color FROM labels WHERE user_id = ?').all(user.id).map((r) => [r.id, r]));
    const rows = ids.filter((id) => found.has(id)).map((id) => {
      const r = found.get(id);
      return { date: r.date, card: r.card, desc: r.description, cat: r.category, type: r.type, amount: r.amount, labels: (lmap[id] || []).map((l) => lbl.get(l)).filter(Boolean) };
    });
    if (!rows.length) throw bad('None of the selected transactions were found');
    const now = new Date();
    const pad = (x) => String(x).padStart(2, '0');
    const stamp = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
    const lang = b.lang === 'id' ? 'id' : 'en';
    const pdf = transactionsPdf({ generated: pdfText(lang).generated(stamp), rows, lang });
    res.writeHead(200, { 'Content-Type': 'application/pdf', 'Content-Disposition': `attachment; filename="transaksi-${stamp}.pdf"`, 'Content-Length': pdf.length, 'Cache-Control': 'no-store' });
    return res.end(pdf);
  }

  if (p === '/api/demo' && method === 'POST') {
    if (q('SELECT 1 FROM cards WHERE user_id = ? LIMIT 1').get(user.id)) throw bad('Sample data can only be added to an empty account');
    loadSample(user.id);
    return sendJson(res, 201, { ok: true });
  }
  if (p === '/api/reset' && method === 'POST') {
    tx(() => {
      q('DELETE FROM cards WHERE user_id = ?').run(user.id); // cascades to transactions, statements and installments
      q('DELETE FROM limit_groups WHERE user_id = ?').run(user.id);
    });
    return sendJson(res, 200, { ok: true });
  }

  let m;
  /* cards */
  if (p === '/api/cards' && method === 'POST') {
    const b = await readBody(req);
    const group = b.limitGroupId == null ? null : ownLimitGroup(user.id, b.limitGroupId);
    const id = Number(q('INSERT INTO cards (user_id,name,issuer,last4,credit_limit,close_day,due_day,annual_fee,limit_group_id) VALUES (?,?,?,?,?,?,?,?,?)')
      .run(user.id, ...cardValues(b), group).lastInsertRowid);
    return sendJson(res, 201, { id });
  }
  if ((m = p.match(/^\/api\/cards\/(\d+)$/))) {
    const id = Number(m[1]);
    if (!q('SELECT 1 FROM cards WHERE id = ? AND user_id = ?').get(id, user.id)) throw new HttpError(404, 'Card not found');
    if (method === 'PUT') {
      const b = await readBody(req);
      const v = cardValues(b);
      tx(() => {
        q('UPDATE cards SET name=?, issuer=?, last4=?, credit_limit=?, close_day=?, due_day=?, annual_fee=? WHERE id=? AND user_id=?').run(...v, id, user.id);
        // Without limitGroupId the card stays in its group; null takes it out.
        if (b.limitGroupId !== undefined) {
          q('UPDATE cards SET limit_group_id = ? WHERE id = ? AND user_id = ?').run(b.limitGroupId === null ? null : ownLimitGroup(user.id, b.limitGroupId), id, user.id);
          dropEmptyLimitGroups(user.id);
        }
      });
      return sendJson(res, 200, { ok: true });
    }
    if (method === 'DELETE') {
      tx(() => { q('DELETE FROM cards WHERE id = ? AND user_id = ?').run(id, user.id); dropEmptyLimitGroups(user.id); });
      return sendJson(res, 200, { ok: true });
    }
  }

  /* shared limits: cards that use one credit limit together */
  // Creates the group, or updates group "id". Its cards become exactly cardIds; cards picked from another group move here.
  const saveLimitGroup = (b, id) => tx(() => {
    const v = limitGroupValues(b);
    if (id && !q('SELECT 1 FROM limit_groups WHERE id = ? AND user_id = ?').get(id, user.id)) throw new HttpError(404, 'Shared limit not found');
    const cards = [...new Set(Array.isArray(b.cardIds) ? b.cardIds : [])];
    if (cards.length < 2) throw bad('Choose at least two cards');
    cards.forEach((c) => { if (!Number.isInteger(c)) throw bad('Choose one of your cards'); ownCard(user.id, c); });
    if (q('SELECT 1 FROM limit_groups WHERE user_id = ? AND name = ? AND id != ?').get(user.id, v[0], id || 0)) throw new HttpError(409, 'A shared limit with that name already exists');
    if (id) {
      q('UPDATE limit_groups SET name = ?, credit_limit = ? WHERE id = ?').run(...v, id);
      q('UPDATE cards SET limit_group_id = NULL WHERE limit_group_id = ?').run(id);
    } else id = Number(q('INSERT INTO limit_groups (user_id,name,credit_limit) VALUES (?,?,?)').run(user.id, ...v).lastInsertRowid);
    cards.forEach((c) => q('UPDATE cards SET limit_group_id = ? WHERE id = ?').run(id, c));
    dropEmptyLimitGroups(user.id);
    return id;
  });
  if (p === '/api/limit-groups' && method === 'POST') return sendJson(res, 201, { id: saveLimitGroup(await readBody(req)) });
  if ((m = p.match(/^\/api\/limit-groups\/(\d+)$/))) {
    const id = Number(m[1]);
    if (method === 'PUT') { saveLimitGroup(await readBody(req), id); return sendJson(res, 200, { ok: true }); }
    if (method === 'DELETE') {
      // Its cards stay and go back to their own limit (ON DELETE SET NULL).
      if (!q('DELETE FROM limit_groups WHERE id = ? AND user_id = ?').run(id, user.id).changes) throw new HttpError(404, 'Shared limit not found');
      return sendJson(res, 200, { ok: true });
    }
  }

  /* installments */
  if (p === '/api/installments' && method === 'POST') {
    const b = await readBody(req);
    const id = tx(() => {
      const v = installmentValues(b, (c) => ownCard(user.id, c)), [card, , cat, , tenor, nextDate] = v;
      const billed = whole(b.billed ?? 0, 'Months already billed', 0, tenor - 1);
      // Purchases recorded by hand become months of the plan, so nothing is posted twice.
      if (b.transactionIds !== undefined && !Array.isArray(b.transactionIds)) throw bad('Linked transactions must be a list');
      const links = new Map();
      for (const t of new Set(b.transactionIds || [])) {
        const r = Number.isInteger(t) ? q('SELECT * FROM transactions WHERE id = ? AND user_id = ?').get(t, user.id) : null;
        if (!r || r.card_id !== card || r.type !== 'Purchase') throw bad('Choose purchases on the same card');
        if (r.installment_id !== null) throw bad('A transaction already belongs to another installment');
        const no = monthOf(r.description);
        if (no === null) throw bad('Linked transactions must end in a month such as 1/12');
        if (no > billed) throw bad('Months already billed must include the linked transactions');
        if (links.has(no)) throw bad('Two linked transactions are for the same month');
        links.set(no, r);
      }
      // A plan billed on Jan 31 and next on Feb 28 belongs to day 31, not 28.
      const day = Math.max(...[...links.values()].map((r) => Number(r.date.slice(8))), 1);
      const billDay = onDay(nextDate, day) === nextDate ? day : Number(nextDate.slice(8));
      ensureCategory(user.id, cat);
      const newId = Number(q('INSERT INTO installments (user_id,card_id,name,category,amount,tenor,next_date,holds_limit,billed,bill_day) VALUES (?,?,?,?,?,?,?,?,?,?)')
        .run(user.id, ...v, billed, billDay).lastInsertRowid);
      for (const [no, r] of links) q('UPDATE transactions SET installment_id = ?, installment_no = ? WHERE id = ?').run(newId, no, r.id);
      return newId;
    });
    return sendJson(res, 201, { id });
  }
  if ((m = p.match(/^\/api\/installments\/(\d+)(\/payoff)?$/))) {
    const id = Number(m[1]);
    const plan = () => q('SELECT * FROM installments WHERE id = ? AND user_id = ?').get(id, user.id);
    if (!plan()) throw new HttpError(404, 'Installment not found');
    // Months that are due belong to the plan as it was. "billed" is what the client saw: if a month was posted since,
    // its amounts and dates are out of date and must not be saved.
    const current = (b) => {
      postDue(user.id);
      const r = plan();
      if (!r) throw new HttpError(404, 'Installment not found');
      if (r.settled_date) throw new HttpError(409, 'This installment is already paid off');
      if (b.billed !== undefined && b.billed !== r.billed) throw new HttpError(409, 'A new month was billed in the meantime. Check the installment and try again.');
      return r;
    };
    if (m[2] && method === 'POST') {
      const b = await readBody(req);
      const amount = money(b.amount, 'Amount'), d = date(b.date, 'Payoff date');
      tx(() => {
        const r = current(b);
        if (r.billed >= r.tenor) throw new HttpError(409, 'This installment is already fully billed');
        if (amount > 0) postInstallment(r, { no: null, date: d, desc: r.name + ' payoff', amount });
        q('UPDATE installments SET settled_date = ? WHERE id = ?').run(d, id);
      });
      return sendJson(res, 200, { ok: true });
    }
    if (!m[2] && method === 'PUT') {
      const b = await readBody(req);
      tx(() => {
        const r = current(b), v = installmentValues(b, (c) => ownCard(user.id, c)), [, , cat, , tenor, nextDate] = v;
        if (tenor < r.billed) throw bad('Number of months cannot be less than the months already billed');
        if (cat !== r.category) ensureCategory(user.id, cat);
        q('UPDATE installments SET card_id=?, name=?, category=?, amount=?, tenor=?, next_date=?, holds_limit=?, bill_day=? WHERE id=?')
          .run(...v, nextDate === r.next_date ? r.bill_day : Number(nextDate.slice(8)), id);
      });
      return sendJson(res, 200, { ok: true });
    }
    if (!m[2] && method === 'DELETE') {
      // Its transactions stay as normal purchases.
      tx(() => {
        q('UPDATE transactions SET installment_id = NULL, installment_no = NULL WHERE installment_id = ?').run(id);
        q('DELETE FROM installments WHERE id = ?').run(id);
      });
      return sendJson(res, 200, { ok: true });
    }
  }

  /* transactions */
  const readTx = async () => {
    const b = await readBody(req);
    return { v: txValues(b, (id) => ownCard(user.id, id)), labels: labelIds(user.id, b.labels) };
  };
  if (p === '/api/transactions' && method === 'POST') {
    const { v, labels } = await readTx();
    const id = tx(() => {
      const newId = Number(q('INSERT INTO transactions (user_id,card_id,date,description,category,type,amount) VALUES (?,?,?,?,?,?,?)').run(user.id, ...v).lastInsertRowid);
      setTxLabels(newId, labels);
      return newId;
    });
    return sendJson(res, 201, { id });
  }
  if ((m = p.match(/^\/api\/transactions\/(\d+)$/))) {
    const id = Number(m[1]);
    if (!q('SELECT 1 FROM transactions WHERE id = ? AND user_id = ?').get(id, user.id)) throw new HttpError(404, 'Transaction not found');
    if (method === 'PUT') {
      const { v, labels } = await readTx();
      tx(() => {
        q('UPDATE transactions SET card_id=?, date=?, description=?, category=?, type=?, amount=? WHERE id=? AND user_id=?').run(...v, id, user.id);
        setTxLabels(id, labels);
      });
      return sendJson(res, 200, { ok: true });
    }
    if (method === 'DELETE') { q('DELETE FROM transactions WHERE id = ? AND user_id = ?').run(id, user.id); return sendJson(res, 200, { ok: true }); }
  }

  /* statements */
  if (p === '/api/statements' && method === 'POST') {
    const b = await readBody(req);
    const id = Number(q('INSERT INTO statements (user_id,card_id,stmt_date,due_date,stmt_balance,min_due) VALUES (?,?,?,?,?,?)')
      .run(user.id, ...stmtValues(b, (c) => ownCard(user.id, c))).lastInsertRowid);
    return sendJson(res, 201, { id });
  }
  if ((m = p.match(/^\/api\/statements\/(\d+)(\/pay)?$/))) {
    const id = Number(m[1]);
    const s = q('SELECT * FROM statements WHERE id = ? AND user_id = ?').get(id, user.id);
    if (!s) throw new HttpError(404, 'Statement not found');
    if (m[2] && method === 'POST') {
      const b = await readBody(req);
      const amount = money(b.amount, 'Amount');
      if (amount <= 0) throw bad('Amount must be more than zero');
      const d = date(b.date, 'Payment date');
      tx(() => {
        q('UPDATE statements SET paid = paid + ?, paid_date = ? WHERE id = ?').run(amount, d, id);
        q('INSERT INTO transactions (user_id,card_id,date,description,category,type,amount) VALUES (?,?,?,?,?,?,?)')
          .run(user.id, s.card_id, d, 'Payment for statement ' + s.stmt_date, 'Other', 'Payment', amount);
      });
      return sendJson(res, 200, { ok: true });
    }
    if (!m[2] && method === 'DELETE') { q('DELETE FROM statements WHERE id = ? AND user_id = ?').run(id, user.id); return sendJson(res, 200, { ok: true }); }
  }

  /* labels */
  if (p === '/api/transactions/labels' && method === 'POST') {
    const b = await readBody(req);
    if (!Array.isArray(b.ids) || !b.ids.length || b.ids.length > 5000) throw bad('Select between 1 and 5000 transactions');
    const add = labelIds(user.id, b.add), remove = labelIds(user.id, b.remove);
    if (!add.length && !remove.length) throw bad('Choose a label');
    let updated = 0, skipped = 0;
    tx(() => {
      for (const raw of new Set(b.ids.map(Number))) {
        if (!q('SELECT 1 FROM transactions WHERE id = ? AND user_id = ?').get(raw, user.id)) continue;
        const cur = q('SELECT label_id FROM transaction_labels WHERE transaction_id = ? ORDER BY label_id').all(raw).map((r) => r.label_id);
        const next = cur.filter((x) => !remove.includes(x));
        add.forEach((a) => { if (!next.includes(a)) next.push(a); });
        if (next.length > MAX_LABELS_PER_TX) { skipped++; continue; }
        if (next.length !== cur.length || next.some((x) => !cur.includes(x))) { setTxLabels(raw, next); updated++; }
      }
    });
    return sendJson(res, 200, { updated, skipped });
  }
  if (p === '/api/labels' && method === 'POST') {
    const [name, color] = labelValues(await readBody(req));
    if (q('SELECT COUNT(*) AS n FROM labels WHERE user_id = ?').get(user.id).n >= MAX_LABELS) throw bad(`You can have up to ${MAX_LABELS} labels`);
    if (q('SELECT 1 FROM labels WHERE user_id = ? AND name = ?').get(user.id, name)) throw new HttpError(409, 'That label already exists');
    return sendJson(res, 201, { id: Number(q('INSERT INTO labels (user_id,name,color) VALUES (?,?,?)').run(user.id, name, color).lastInsertRowid) });
  }
  if ((m = p.match(/^\/api\/labels\/(\d+)$/)) && method === 'DELETE') {
    q('DELETE FROM labels WHERE id = ? AND user_id = ?').run(Number(m[1]), user.id);
    return sendJson(res, 200, { ok: true });
  }

  /* categories */
  if (p === '/api/categories' && method === 'POST') {
    const name = categoryName(await readBody(req));
    if (q('SELECT 1 FROM categories WHERE user_id = ? AND name = ? COLLATE NOCASE').get(user.id, name)) throw new HttpError(409, 'That category already exists');
    return sendJson(res, 201, { id: Number(q('INSERT INTO categories (user_id,name) VALUES (?,?)').run(user.id, name).lastInsertRowid) });
  }
  if ((m = p.match(/^\/api\/categories\/(\d+)$/)) && method === 'DELETE') {
    q('DELETE FROM categories WHERE id = ? AND user_id = ?').run(Number(m[1]), user.id);
    return sendJson(res, 200, { ok: true });
  }

  throw new HttpError(404, 'Not found');
}

/* ---------------- static files ---------------- */
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.json': 'application/json', '.woff2': 'font/woff2', '.webmanifest': 'application/manifest+json' };
// Cloudflare rewrites Cache-Control on .js/.css, so index.html points at content-hashed URLs
// (./app.js?v=<hash>) to bust stale caches after a deploy. Computed once: files are read-only.
// The build id is a hash of the result, so it changes only with the front end; public/update.js compares it with /api/version.
function versionedIndexHtml(dir) {
  const hash = (data) => crypto.createHash('sha256').update(data).digest('hex').slice(0, 10);
  const page = fs.readFileSync(path.join(dir, 'index.html'), 'utf8').replace(
    /(href|src)="\.\/([\w.-]+\.(?:css|js))"/g,
    (m, attr, name) => {
      let data;
      try { data = fs.readFileSync(path.join(dir, name)); } catch { return m; }
      return `${attr}="./${name}?v=${hash(data)}"`;
    });
  const build = hash(page);
  return { build, html: page.replace('</head>', `  <meta name="suite-build" content="${build}">\n</head>`) };
}
const INDEX = versionedIndexHtml(PUBLIC_DIR);
function serveStatic(req, res, url) {
  let rel;
  try { rel = decodeURIComponent(url.pathname); } catch { res.writeHead(400); return res.end('Bad request'); }
  if (rel.includes('\0')) { res.writeHead(400); return res.end('Bad request'); }
  if (rel === '/') rel = '/index.html';
  if (rel === '/index.html') {
    res.writeHead(200, { 'Content-Type': MIME['.html'], 'Cache-Control': 'no-cache' });
    return res.end(req.method === 'HEAD' ? undefined : INDEX.html);
  }
  const file = path.normalize(path.join(PUBLIC_DIR, rel));
  if (!file.startsWith(PUBLIC_DIR + path.sep)) { res.writeHead(403); return res.end('Forbidden'); }
  const type = MIME[path.extname(file)];
  if (!type) { res.writeHead(404, { 'Content-Type': 'text/plain' }); return res.end('Not found'); }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404, { 'Content-Type': 'text/plain' }); return res.end('Not found'); }
    res.writeHead(200, { 'Content-Type': type, 'Cache-Control': path.extname(file) === '.woff2' ? 'public, max-age=31536000, immutable' : 'no-cache' });
    res.end(req.method === 'HEAD' ? undefined : data);
  });
}

const SECURITY = {
  'Content-Security-Policy': "default-src 'self'; style-src 'self' 'unsafe-inline'; script-src 'self'; img-src 'self' data: blob:; font-src 'self'; connect-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
  'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'same-origin', 'X-Frame-Options': 'DENY',
  'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Resource-Policy': 'same-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
  ...(COOKIE_SECURE ? { 'Strict-Transport-Security': 'max-age=31536000' } : {}),
};

const server = http.createServer(async (req, res) => {
  for (const [k, v] of Object.entries(SECURITY)) res.setHeader(k, v);
  let host = '';
  try { host = new URL('http://' + (req.headers.host || '')).hostname.toLowerCase(); } catch { host = ''; }
  if (!ALLOWED_HOSTS.has(host)) { res.writeHead(421, { 'Content-Type': 'text/plain' }); return res.end('Unknown host. Add it to ALLOWED_HOSTS to allow it.'); }
  try {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname.startsWith('/api/')) await handleApi(req, res, url);
    else if (req.method === 'GET' || req.method === 'HEAD') serveStatic(req, res, url);
    else { res.writeHead(405); res.end(); }
  } catch (e) {
    if (res.headersSent) return res.end();
    if (e instanceof HttpError) return sendJson(res, e.status, { error: e.message });
    console.error(e);
    sendJson(res, 500, { error: 'Something went wrong on the server' });
  }
});
// Slow-client protection.
server.headersTimeout = 20e3;
server.requestTimeout = 30e3;

if (require.main === module) {
  server.listen(PORT, HOST, () => {
    console.log(`Kartu Kredit Tracker running at http://${HOST === '0.0.0.0' ? 'localhost' : HOST}:${PORT}`);
    console.log(`Database file: ${DB_PATH}`);
  });
  const backups = scheduleBackups(db, {
    dir: process.env.BACKUP_DIR || path.join(path.dirname(DB_PATH), 'backups'),
    prefix: 'tracker',
    keep: Number(process.env.BACKUP_KEEP) || 14,
    intervalHours: process.env.BACKUP_INTERVAL_HOURS === undefined ? 24 : Number(process.env.BACKUP_INTERVAL_HOURS),
  });
  // Close the database cleanly so the WAL is checkpointed on restart or shutdown.
  const shutdown = () => {
    if (backups) backups.stop();
    server.close(() => { try { db.close(); } catch { /* already closed */ } process.exit(0); });
    server.closeAllConnections();
    setTimeout(() => process.exit(0), 3000).unref();
  };
  process.once('SIGTERM', shutdown);
  process.once('SIGINT', shutdown);
}
module.exports = { server, versionedIndexHtml };
