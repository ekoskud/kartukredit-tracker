'use strict';
// Installments: migration, posting, API rules, backup round trip. Uses a throwaway database and a fixed clock. Run: npm test
const os = require('node:os'), fs = require('node:fs'), path = require('node:path'), assert = require('node:assert/strict');
const { mock } = require('node:test');
const { DatabaseSync } = require('node:sqlite');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kk-inst-'));
process.env.DB_PATH = path.join(dir, 'tracker.db');
delete process.env.APP_TZ;
process.env.TZ = 'UTC'; // like a container; bills must still follow Jakarta time

// The card and transaction tables as the release before installments made them.
const raw = new DatabaseSync(process.env.DB_PATH);
raw.exec(`
CREATE TABLE users (id INTEGER PRIMARY KEY AUTOINCREMENT, username TEXT NOT NULL UNIQUE COLLATE NOCASE, salt TEXT NOT NULL, pass_hash TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')),
  labels_seeded INTEGER NOT NULL DEFAULT 0, pin_set INTEGER NOT NULL DEFAULT 0);
CREATE TABLE limit_groups (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, name TEXT NOT NULL COLLATE NOCASE, credit_limit REAL NOT NULL, UNIQUE (user_id, name));
CREATE TABLE cards (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, name TEXT NOT NULL, issuer TEXT NOT NULL DEFAULT '',
  last4 TEXT NOT NULL DEFAULT '', credit_limit REAL NOT NULL DEFAULT 0, close_day INTEGER, due_day INTEGER, annual_fee REAL NOT NULL DEFAULT 0, limit_group_id INTEGER REFERENCES limit_groups(id) ON DELETE SET NULL);
CREATE TABLE transactions (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, card_id INTEGER NOT NULL REFERENCES cards(id) ON DELETE CASCADE, date TEXT NOT NULL,
  description TEXT NOT NULL, category TEXT NOT NULL, type TEXT NOT NULL CHECK (type IN ('Purchase','Payment','Refund','Fee/Interest')), amount REAL NOT NULL CHECK (amount >= 0));
INSERT INTO users (id, username, salt, pass_hash) VALUES (1, 'owner', '', '');
INSERT INTO cards (id, user_id, name, credit_limit) VALUES (1, 1, 'Old', 10);
INSERT INTO transactions (id, user_id, card_id, date, description, category, type, amount) VALUES (1, 1, 1, '2026-01-01', 'Old', 'Other', 'Purchase', 5);
`);
const { server } = require('../server.js');
const SERVER = require.resolve('../server.js');
// Named columns: on Node 22 the first SELECT * of a connection opened before the migration still has the old columns.
const oldRows = raw.prepare('SELECT id, user_id, card_id, date, description, category, type, amount, installment_id, installment_no FROM transactions').all().map((r) => ({ ...r }));
assert.deepEqual(oldRows, [{ id: 1, user_id: 1, card_id: 1, date: '2026-01-01', description: 'Old', category: 'Other', type: 'Purchase', amount: 5, installment_id: null, installment_no: null }]);
raw.exec('PRAGMA foreign_keys = ON; DELETE FROM users');

// Only the date is mocked; timers stay real.
const at = (iso) => { mock.timers.reset(); mock.timers.enable({ apis: ['Date'], now: new Date(iso) }); };
const noon = (day) => at(day + 'T12:00:00+07:00');

let base, cookie = '';
async function call(method, p, body) {
  const r = await fetch(base + p, { method, headers: { 'X-Requested-With': 'fetch', 'Content-Type': 'application/json', cookie }, body: body === undefined ? undefined : JSON.stringify(body) });
  const sc = r.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0];
  const text = await r.text(); let json; try { json = JSON.parse(text); } catch { json = text; }
  return { status: r.status, json };
}
const ok = async (method, p, body) => { const r = await call(method, p, body); assert.ok(r.status < 300, `${method} ${p}: ${r.status} ${JSON.stringify(r.json)}`); return r.json; };
const data = () => ok('GET', '/api/data');
const fails = async (status, message, method, p, body) => {
  const before = await data(), r = await call(method, p, body);
  assert.deepEqual([r.status, r.json.error], [status, message]);
  assert.deepEqual(await data(), before); // rejected requests change nothing
};
const plan = async (id) => (await data()).installments.find((x) => x.id === id);
// The transactions of a plan, oldest first: [date, description, amount]
const posted = async (id) => (await data()).transactions.filter((x) => x.installmentId === id).reverse().map((x) => [x.date, x.desc, x.amount]);
const held = (x) => (x.holdsLimit && !x.settledDate ? x.amount * (x.tenor - x.billed) : 0);
const balance = (d, card) => d.transactions.filter((x) => x.cardId === card).reduce((n, x) => n + (x.type === 'Purchase' || x.type === 'Fee/Interest' ? x.amount : -x.amount), 0);
const used = async (card) => { const d = await data(); return balance(d, card) + d.installments.filter((x) => x.cardId === card).reduce((n, x) => n + held(x), 0); };

(async () => {
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = 'http://127.0.0.1:' + server.address().port;
  noon('2026-11-20');
  assert.equal((await call('POST', '/api/installments', {})).status, 401);
  await ok('POST', '/api/auth/setup', { pin: '482915' });
  raw.exec('UPDATE sessions SET expires_at = 9e15'); // the clock jumps over the 30 days of a session
  const card = (await ok('POST', '/api/cards', { name: 'A', limit: 50000000 })).id, other = (await ok('POST', '/api/cards', { name: 'B', limit: 1 })).id;
  const good = { name: 'Power Cash', cardId: card, amount: 625000, tenor: 12, billed: 0, nextDate: '2026-11-27', cat: 'Installment', holdsLimit: true };
  const add = async (change) => (await ok('POST', '/api/installments', { ...good, ...change })).id;

  // validation
  const bad = (message, change) => fails(400, message, 'POST', '/api/installments', { ...good, ...change });
  await bad('Installment name is required', { name: ' ' });
  await bad('Installment name is too long', { name: 'x'.repeat(191) });
  await bad('Category is required', { cat: '' });
  for (const cardId of [999, null, {}]) await bad('Choose one of your cards', { cardId });
  for (const amount of [undefined, null, '', -1, 'x', {}, 1e14]) await bad('Monthly amount must be a positive number', { amount });
  await bad('Monthly amount must be a whole number of rupiah', { amount: 1.5 });
  await bad('Monthly amount must be more than zero', { amount: 0 });
  for (const tenor of [undefined, null, 1, 121, 2.5, '12', true, [12]]) await bad('Number of months must be between 2 and 120', { tenor });
  for (const billed of [-1, 12, 1.5, '1', true]) await bad('Months already billed must be between 0 and 11', { billed });
  for (const nextDate of [undefined, '2026-02-30', '1999-12-31', 5]) await bad('Next billing date must be a valid date', { nextDate });
  for (const holdsLimit of [null, 1, 'true']) await bad('The credit limit setting must be on or off', { holdsLimit });
  for (const transactionIds of [null, {}, 'x']) await bad('Linked transactions must be a list', { transactionIds });

  // create: the category is added once, whatever its case
  const id = await add({ name: ' Power Cash ' });
  let d = await data();
  assert.deepEqual(d.installments, [{ id, cardId: card, name: 'Power Cash', cat: 'Installment', amount: 625000, tenor: 12, billed: 0, nextDate: '2026-11-27', billDay: 27, holdsLimit: true, settledDate: '' }]);
  assert.deepEqual([d.transactions.length, held(d.installments[0])], [0, 7500000]);
  await ok('DELETE', '/api/installments/' + await add({ cat: 'installment' }));
  assert.equal((await data()).categories.filter((c) => /^installment$/i.test(c.name)).length, 1);

  // today starts at midnight in Jakarta (17:00 UTC), not at midnight UTC
  at('2026-11-26T16:59:59Z');
  assert.deepEqual(await posted(id), []);
  at('2026-11-26T17:00:00Z');
  const before = 7500000;
  assert.deepEqual(await posted(id), [['2026-11-27', 'Power Cash 1/12', 625000]]);
  assert.equal(await used(card), before); // moved from held to balance
  for (let i = 0; i < 3; i++) await data();
  await Promise.all([data(), data(), ok('GET', '/api/export/backup.json')]);
  assert.equal((await posted(id)).length, 1);
  assert.throws(() => raw.prepare("INSERT INTO transactions (user_id,card_id,date,description,category,type,amount,installment_id,installment_no) SELECT user_id,card_id,date,description,category,type,amount,installment_id,installment_no FROM transactions").run(), /UNIQUE/);
  d = await data();
  assert.deepEqual([d.transactions[0].type, d.transactions[0].cat, d.transactions[0].installmentNo, d.transactions[0].labels], ['Purchase', 'Installment', 1, []]);

  // later months copy the labels of the month before; missed months are caught up, also by an export
  const [l1, l2] = d.labels.map((x) => x.id);
  const first = d.transactions[0];
  await ok('PUT', '/api/transactions/' + first.id, { ...first, desc: 'Renamed', amount: 700000, labels: [l1, l2] });
  assert.deepEqual([(await plan(id)).name, (await plan(id)).amount, (await plan(id)).billed], ['Power Cash', 625000, 1]);
  noon('2027-02-26');
  const csv = await ok('GET', '/api/export.csv');
  assert.match(csv, /2027-01-27,A,Power Cash 3\/12,Installment,/);
  assert.deepEqual(await posted(id), [['2026-11-27', 'Renamed', 700000], ['2026-12-27', 'Power Cash 2/12', 625000], ['2027-01-27', 'Power Cash 3/12', 625000]]);
  d = await data();
  assert.ok(d.transactions.every((x) => JSON.stringify(x.labels) === JSON.stringify([l1, l2])));
  assert.equal((await plan(id)).nextDate, '2027-02-27');

  // a deleted month stays deleted and still counts as billed
  await ok('DELETE', '/api/transactions/' + d.transactions[0].id);
  assert.deepEqual([(await posted(id)).length, (await plan(id)).billed], [2, 3]);

  // month ends: 31 -> 28 -> 31 -> 30, and 29 in a leap year
  noon('2027-01-01');
  const end = await add({ name: 'End', tenor: 5, nextDate: '2027-01-31' }), leap = await add({ name: 'Leap', tenor: 3, nextDate: '2027-12-30' });
  noon('2028-12-31');
  assert.deepEqual((await posted(end)).map((x) => x[0]), ['2027-01-31', '2027-02-28', '2027-03-31', '2027-04-30', '2027-05-31']);
  assert.deepEqual((await posted(leap)).map((x) => x[0]), ['2027-12-30', '2028-01-30', '2028-02-29']);
  assert.equal((await plan(end)).billed, 5); // finished: nothing more is posted
  assert.equal(held(await plan(end)), 0);
  assert.equal((await posted(id)).length, 11);
  await fails(409, 'This installment is already fully billed', 'POST', `/api/installments/${end}/payoff`, { amount: 1, date: '2028-12-31' });

  // edit: future bills only
  await ok('POST', '/api/reset');
  assert.deepEqual([(await data()).installments, raw.prepare('SELECT COUNT(*) AS n FROM installments').get().n], [[], 0]);
  noon('2026-10-31');
  const c1 = (await ok('POST', '/api/cards', { name: 'A', limit: 100 })).id, c2 = (await ok('POST', '/api/cards', { name: 'B', limit: 100 })).id;
  good.cardId = c1;
  const e = await add({ name: 'FTL', amount: 900, tenor: 6, nextDate: '2026-10-31' });
  assert.equal((await posted(e)).length, 1);
  const full = { name: 'FTL', cardId: c1, amount: 900, tenor: 6, nextDate: '2026-11-30', cat: 'Installment', holdsLimit: true, billed: 1 };
  await ok('PUT', '/api/installments/' + e, { ...full, name: 'Laptop', amount: 800, cardId: c2, cat: 'Gadgets' });
  assert.deepEqual(await plan(e), { id: e, cardId: c2, name: 'Laptop', cat: 'Gadgets', amount: 800, tenor: 6, billed: 1, nextDate: '2026-11-30', billDay: 31, holdsLimit: true, settledDate: '' });
  assert.ok((await data()).categories.some((c) => c.name === 'Gadgets'));
  assert.deepEqual([await used(c1), await used(c2)], [900, 4000]);
  noon('2026-12-31');
  assert.deepEqual(await posted(e), [['2026-10-31', 'FTL 1/6', 900], ['2026-11-30', 'Laptop 2/6', 800], ['2026-12-31', 'Laptop 3/6', 800]]);
  await fails(400, 'Number of months cannot be less than the months already billed', 'PUT', '/api/installments/' + e, { ...full, billed: 3, tenor: 2 });
  await fails(400, 'Monthly amount must be more than zero', 'PUT', '/api/installments/' + e, { ...full, billed: 3, amount: 0 });
  await fails(409, 'A new month was billed in the meantime. Check the installment and try again.', 'PUT', '/api/installments/' + e, full);
  await ok('PUT', '/api/installments/' + e, { ...full, billed: 3, nextDate: '2027-01-15', holdsLimit: false });
  assert.deepEqual([(await plan(e)).billDay, held(await plan(e))], [15, 0]);
  // shortened to what was billed: finished; extended again: goes on
  await ok('PUT', '/api/installments/' + e, { ...full, billed: 3, tenor: 3, nextDate: '2027-01-15' });
  noon('2027-01-20');
  assert.equal((await plan(e)).billed, 3);
  await ok('PUT', '/api/installments/' + e, { ...full, billed: 3, tenor: 6, nextDate: '2027-01-15' });
  assert.deepEqual([(await plan(e)).billed, (await plan(e)).nextDate], [4, '2027-02-15']);

  // months that are due are posted with the old values before an edit or payoff is checked
  noon('2027-02-15');
  let r = await call('PUT', '/api/installments/' + e, { ...full, billed: 4, amount: 1 });
  assert.equal(r.status, 409);
  assert.deepEqual((await posted(e)).at(-1), ['2027-02-15', 'FTL 5/6', 900]);

  // pay off early
  await fails(400, 'Amount must be a positive number', 'POST', `/api/installments/${e}/payoff`, { date: '2027-02-16' });
  await fails(400, 'Payoff date must be a valid date', 'POST', `/api/installments/${e}/payoff`, { amount: 1 });
  await fails(409, 'A new month was billed in the meantime. Check the installment and try again.', 'POST', `/api/installments/${e}/payoff`, { amount: 900, date: '2027-02-16', billed: 4 });
  assert.equal(held(await plan(e)), 900);
  await ok('POST', `/api/installments/${e}/payoff`, { amount: 950, date: '2027-02-16', billed: 5 });
  assert.deepEqual((await posted(e)).at(-1), ['2027-02-16', 'FTL payoff', 950]);
  assert.deepEqual([(await plan(e)).settledDate, held(await plan(e))], ['2027-02-16', 0]);
  await fails(409, 'This installment is already paid off', 'POST', `/api/installments/${e}/payoff`, { amount: 1, date: '2027-02-16' });
  await fails(409, 'This installment is already paid off', 'PUT', '/api/installments/' + e, full);
  noon('2027-12-31');
  assert.equal((await posted(e)).length, 6); // nothing after the payoff
  const free = await add({ name: 'Free', nextDate: '2028-01-31' }), count = (await data()).transactions.length;
  await ok('POST', `/api/installments/${free}/payoff`, { amount: 0, date: '2027-12-31' });
  assert.deepEqual([(await data()).transactions.length, (await plan(free)).settledDate], [count, '2027-12-31']);

  // delete keeps the transactions
  await ok('DELETE', '/api/installments/' + e);
  d = await data();
  assert.deepEqual([d.transactions.length, d.transactions.some((x) => x.installmentId), d.installments.length], [count, false, 1]);
  for (const [m, p] of [['PUT', ''], ['DELETE', ''], ['POST', '/payoff']]) await fails(404, 'Installment not found', m, `/api/installments/${e}${p}`, full);

  // link purchases recorded by hand
  noon('2027-03-01');
  await ok('POST', '/api/reset');
  const c = (await ok('POST', '/api/cards', { name: 'A', limit: 100 })).id, o = (await ok('POST', '/api/cards', { name: 'B', limit: 100 })).id;
  const buy = async (desc, date, change) => (await ok('POST', '/api/transactions', { cardId: c, date, desc, cat: 'Installment', type: 'Purchase', amount: 500, ...change })).id;
  const t1 = await buy('Sofa 1/4', '2027-01-31', { labels: [l1] }), t2 = await buy('Sofa 2/4', '2027-02-28', { labels: [l2] });
  const sofa = { ...good, name: 'Sofa', cardId: c, amount: 500, tenor: 4, billed: 2, nextDate: '2027-03-31', transactionIds: [t1, t2] };
  const link = (message, change) => fails(400, message, 'POST', '/api/installments', { ...sofa, ...change });
  const same = 'Choose purchases on the same card';
  for (const x of [999, String(t1), null, {}, 1.5]) await link(same, { transactionIds: [x] });
  await link(same, { transactionIds: [t1, await buy('Sofa 2/4', '2027-02-28', { cardId: o })] });
  await link(same, { transactionIds: [await buy('Sofa 1/4', '2027-02-28', { type: 'Refund' })] });
  for (const desc of ['Sofa', 'Sofa 5/4', 'Sofa 0/4', 'Sofa1/4', '1/4', 'Sofa 1/1', 'Sofa 1/4 x']) await link('Linked transactions must end in a month such as 1/12', { transactionIds: [await buy(desc, '2027-02-28')] });
  await link('Months already billed must include the linked transactions', { billed: 1 });
  const twin = await buy('Sofa 2/4', '2027-02-27');
  await link('Two linked transactions are for the same month', { transactionIds: [t1, t2, twin] });
  const n = (await data()).transactions.length;
  const s = (await ok('POST', '/api/installments', sofa)).id;
  d = await data();
  assert.deepEqual([d.transactions.length, (await plan(s)).billDay], [n, 31]);
  assert.deepEqual(d.transactions.filter((x) => x.installmentId === s).map((x) => [x.id, x.installmentNo]), [[t2, 2], [t1, 1]]);
  await link('A transaction already belongs to another installment', {});
  noon('2027-04-30');
  assert.deepEqual((await posted(s)).slice(2), [['2027-03-31', 'Sofa 3/4', 500], ['2027-04-30', 'Sofa 4/4', 500]]);
  assert.deepEqual((await data()).transactions.find((x) => x.desc === 'Sofa 4/4').labels, [l2]);

  // backup round trip: an active plan, a paid off one, and one that does not hold the limit
  const run = await add({ name: 'Run', cardId: c, nextDate: '2027-03-31', holdsLimit: false }), off = await add({ name: 'Off', cardId: o, nextDate: '2027-04-30' });
  await data();
  await ok('POST', `/api/installments/${off}/payoff`, { amount: 5, date: '2027-04-30' });
  assert.equal((await plan(run)).billDay, 31);
  const file = await ok('GET', '/api/export/backup.json');
  // Ids change on restore: replace them with positions to compare two backups.
  const normal = ({ data: x }) => {
    const pos = (list) => new Map(list.map((y, i) => [y.id, i])), cp = pos(x.cards), lp = pos(x.labels), ip = pos(x.installments);
    return { ...x, cards: x.cards.map((y) => ({ ...y, id: 0 })), labels: x.labels.map((y) => ({ ...y, id: 0 })), installments: x.installments.map((y) => ({ ...y, id: 0, cardId: cp.get(y.cardId) })),
      transactions: x.transactions.map((y) => ({ ...y, id: 0, cardId: cp.get(y.cardId), labels: y.labels.map((l) => lp.get(l)), ...(y.installmentId ? { installmentId: ip.get(y.installmentId) } : {}) })) };
  };
  assert.deepEqual([file.version, file.data.installments.length, file.data.transactions.filter((x) => x.installmentId).length], [1, 3, 8]);
  await ok('POST', '/api/reset');
  await ok('POST', '/api/import', file);
  assert.deepEqual(normal(await ok('GET', '/api/export/backup.json')), normal(file));
  const edit = (fn) => { const x = structuredClone(file); fn(x.data); return x; };
  const reject = (message, fn) => fails(400, message, 'POST', '/api/import', edit(fn));
  const NOT = 'This file is not a Kartu Kredit Tracker backup.';
  await reject(NOT, (x) => { x.installments = null; });
  await reject(NOT, (x) => { x.installments = { length: 1 }; });
  await reject('Installment 2 in the backup is not valid.', (x) => { x.installments[1] = null; });
  await reject('Installment 1 in the backup: ID is not valid', (x) => { delete x.installments[0].id; });
  await reject('Installment 2 in the backup: ID is used more than once', (x) => { x.installments[1].id = x.installments[0].id; });
  await reject('Installment 1 in the backup: Card is not in the backup', (x) => { x.installments[0].cardId = 999; });
  await reject('Installment 1 in the backup: Number of months must be between 2 and 120', (x) => { x.installments[0].tenor = 1; });
  await reject('Installment 1 in the backup: Months already billed must be between 0 and 4', (x) => { x.installments[0].billed = 5; });
  await reject('Installment 1 in the backup: Billing day must be between 1 and 31', (x) => { x.installments[0].billDay = 32; });
  await reject('Installment 1 in the backup: Billing day does not match the next billing date', (x) => { x.installments[0].billDay = 5; });
  await reject('Installment 1 in the backup: Payoff date must be a valid date', (x) => { x.installments[0].settledDate = 'x'; });
  const i1 = file.data.transactions.findIndex((x) => x.installmentNo === 1), tn = `Transaction ${i1 + 1} in the backup: `;
  await reject(tn + 'Installment is not in the backup', (x) => { x.transactions[i1].installmentId = 999; });
  await reject(tn + 'Installment is not in the backup', (x) => { delete x.transactions[i1].installmentId; });
  await reject(tn + 'Installment is not in the backup', (x) => { delete x.installments; });
  for (const no of [0, 5, '1', 1.5, {}]) await reject(tn + 'Installment month must be between 1 and 4', (x) => { x.transactions[i1].installmentNo = no; });
  await reject(tn + 'Installment month is not billed yet', (x) => { x.installments[0].billed = 0; });
  await reject(`Transaction ${i1 + 2} in the backup: Installment month is used more than once`, (x) => { x.transactions[i1 + 1].installmentNo = 1; });
  // restoring an older file bills the months since then
  noon('2027-05-31');
  await ok('POST', '/api/import', file);
  assert.ok((await data()).transactions.some((x) => x.desc === 'Run 3/12' && x.date === '2027-05-31'));
  // a file made before installments existed
  await ok('POST', '/api/import', edit((x) => { delete x.installments; x.transactions.forEach((y) => { delete y.installmentId; delete y.installmentNo; }); }));
  d = await data();
  assert.deepEqual([d.installments, d.transactions.length], [[], file.data.transactions.length]);

  // another user's plans, cards and transactions are out of reach, and not billed
  raw.exec(`INSERT INTO users (id, username, salt, pass_hash) VALUES (77, 'other', '', ''); INSERT INTO cards (id, user_id, name) VALUES (77, 77, 'Other');
    INSERT INTO installments (id, user_id, card_id, name, category, amount, tenor, next_date, bill_day) VALUES (77, 77, 77, 'Other', 'X', 5, 12, '2026-01-01', 1);
    INSERT INTO transactions (id, user_id, card_id, date, description, category, type, amount) VALUES (7700, 77, 77, '2026-01-01', 'Other 1/12', 'X', 'Purchase', 5);`);
  const mine = { ...good, cardId: d.cards[0].id, nextDate: '2027-06-30', billed: 1 };
  for (const [m, p] of [['PUT', ''], ['DELETE', ''], ['POST', '/payoff']]) await fails(404, 'Installment not found', m, '/api/installments/77' + p, { ...mine, date: '2027-01-01' });
  await fails(400, 'Choose one of your cards', 'POST', '/api/installments', { ...mine, cardId: 77 });
  await fails(400, same, 'POST', '/api/installments', { ...mine, transactionIds: [7700] });
  assert.equal(raw.prepare('SELECT billed FROM installments WHERE id = 77').get().billed, 0);
  await ok('POST', '/api/reset');
  assert.equal(raw.prepare('SELECT COUNT(*) AS n FROM installments').get().n, 1);

  // paid or not: the credits of a card settle its charges oldest first (by date, then id)
  noon('2027-06-15');
  const p1 = (await ok('POST', '/api/cards', { name: 'P', limit: 100 })).id, p2 = (await ok('POST', '/api/cards', { name: 'Q', limit: 100 })).id;
  const rec = async (type, amount, day, cardId = p1) => (await ok('POST', '/api/transactions', { cardId, date: day, desc: type, cat: 'Other', type, amount })).id;
  const drop = (txId) => ok('DELETE', '/api/transactions/' + txId);
  // [month (null: payoff), paid] of a plan, oldest first
  const status = async (planId) => (await data()).transactions.filter((x) => x.installmentId === planId).reverse().map((x) => [x.installmentNo, x.paid]);
  const tv = await add({ name: 'TV', cardId: p1, amount: 100, tenor: 4, nextDate: '2027-04-10' });
  const flags = async () => (await status(tv)).map((x) => x[1]);
  assert.deepEqual(await status(tv), [[1, false], [2, false], [3, false]]);
  const pay = await rec('Payment', 99, '2027-06-11');
  assert.deepEqual(await flags(), [false, false, false]); // partly covered is not paid
  const one = await rec('Payment', 1, '2027-06-11');
  assert.deepEqual(await flags(), [true, false, false]); // exactly covered
  await drop(one);
  assert.deepEqual(await flags(), [false, false, false]); // deleting a payment flips it back
  await drop(pay);
  // a payment dated before the charges counts too; refunds are credits, fees are charges
  const early = await rec('Payment', 150, '2027-01-01'), refund = await rec('Refund', 50, '2027-06-12');
  assert.deepEqual(await flags(), [true, true, false]);
  const fee = await rec('Fee/Interest', 1, '2027-04-01');
  assert.deepEqual(await flags(), [true, false, false]);
  await drop(fee);
  // same day: the lower id first. This purchase is newer than month 2, but older by date than month 3
  const same2 = await rec('Purchase', 100, '2027-05-10');
  assert.deepEqual(await flags(), [true, true, false]);
  const older = await rec('Purchase', 100, '2027-05-09');
  assert.deepEqual(await flags(), [true, false, false]);
  await drop(older);
  const third = await rec('Payment', 100, '2027-06-13');
  assert.deepEqual(await flags(), [true, true, false]); // covers the purchase between month 2 and 3
  await drop(same2);
  assert.deepEqual(await flags(), [true, true, true]);
  // cards are separate, and a new month starts unpaid until it is covered; paying too much covers later months
  await rec('Payment', 1000, '2027-06-14', p2);
  const bike = await add({ name: 'Bike', cardId: p2, amount: 600, tenor: 3, nextDate: '2027-05-20' });
  assert.deepEqual(await status(bike), [[1, true]]);
  noon('2027-07-25');
  assert.deepEqual([await flags(), await status(bike)], [[true, true, true, false], [[1, true], [2, false], [3, false]]]);
  const last = await rec('Payment', 5000, '2027-07-25');
  assert.deepEqual([await flags(), await status(bike)], [[true, true, true, true], [[1, true], [2, false], [3, false]]]);
  for (const x of [early, refund, third, last]) await drop(x);
  // a payoff is a charge like any other month
  const car = await add({ name: 'Car', cardId: p1, amount: 10, tenor: 5, nextDate: '2027-07-25' });
  await ok('POST', `/api/installments/${car}/payoff`, { amount: 35, date: '2027-07-25' });
  assert.deepEqual(await status(car), [[1, false], [null, false]]);
  const most = await rec('Payment', 444, '2027-07-25');
  assert.deepEqual(await status(car), [[1, true], [null, false]]);
  await rec('Payment', 1, '2027-07-25');
  assert.deepEqual(await status(car), [[1, true], [null, true]]);
  await drop(most);
  // only in /api/data, and only on installments
  d = await data();
  assert.ok(d.transactions.every((x) => ('paid' in x) === (x.installmentId !== undefined)));
  assert.ok((await ok('GET', '/api/export/backup.json')).data.transactions.every((x) => !('paid' in x)));
  assert.match(await ok('GET', '/api/export.csv'), /^\uFEFF?Date,Card,Description,Category,Labels,Type,Amount \(Rp\)\n/);
  await ok('POST', '/api/reset');
  noon('2027-05-31');

  // deleting a card removes its plans; a moved transaction of such a plan stays
  const x1 = (await ok('POST', '/api/cards', { name: 'X' })).id, x2 = (await ok('POST', '/api/cards', { name: 'Y' })).id;
  const gone = await add({ cardId: x1, nextDate: '2027-05-31' });
  const moved = (await data()).transactions.find((x) => x.installmentId === gone);
  await ok('PUT', '/api/transactions/' + moved.id, { ...moved, cardId: x2 });
  await ok('DELETE', '/api/cards/' + x1);
  d = await data();
  assert.deepEqual([d.installments, d.transactions.map((x) => [x.desc, x.installmentId, x.installmentNo])], [[], [['Power Cash 1/12', undefined, undefined]]]);
  await ok('POST', '/api/import', await ok('GET', '/api/export/backup.json'));

  // the migration can run again
  delete require.cache[SERVER];
  require('../server.js');
  assert.equal((await data()).transactions.length, 1);

  mock.timers.reset();
  raw.close();
  console.log('All installment tests passed');
  server.close(); fs.rmSync(dir, { recursive: true, force: true }); process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
