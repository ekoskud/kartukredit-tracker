'use strict';
// In-app full backup (JSON) and restore. Uses a throwaway database. Run: npm test
const os = require('node:os'), path = require('node:path'), assert = require('node:assert/strict');
process.env.DB_PATH = path.join(os.tmpdir(), 'kk-import-' + Date.now() + '.db');
const { server } = require('../server.js');

let base, cookie = '';
async function call(method, p, body, extra = {}) {
  const r = await fetch(base + p, { method, headers: { 'X-Requested-With': 'fetch', 'Content-Type': 'application/json', cookie, ...extra }, body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body) });
  const sc = r.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0];
  const text = await r.text(); let json; try { json = JSON.parse(text); } catch { json = text; }
  return { status: r.status, json, text, headers: r.headers };
}
async function create(p, body) { const r = await call('POST', p, body); assert.equal(r.status, 201, r.text); return r.json.id; }
// Ids change on restore: replace them (and references) with positions to compare two backups.
function normal(data) {
  const pos = (list) => new Map(list.map((r, i) => [r.id, i]));
  const c = pos(data.cards), l = pos(data.labels);
  return {
    cards: data.cards.map((r, i) => ({ ...r, id: i })), categories: data.categories, labels: data.labels.map((r, i) => ({ ...r, id: i })),
    transactions: data.transactions.map((r, i) => ({ ...r, id: i, cardId: c.get(r.cardId), labels: r.labels.map((x) => l.get(x)) })),
    statements: data.statements.map((r, i) => ({ ...r, id: i, cardId: c.get(r.cardId) })),
  };
}
// The records as the UI receives them, in display order, without ids.
async function view() {
  const d = (await call('GET', '/api/data')).json;
  const card = new Map(d.cards.map((x) => [x.id, x.name])), label = new Map(d.labels.map((x) => [x.id, x.name]));
  return {
    cards: d.cards.map(({ id, ...r }) => r), categories: d.categories.map((x) => x.name), labels: d.labels.map(({ id, ...r }) => r),
    transactions: d.transactions.map(({ id, cardId, labels, ...r }) => ({ ...r, card: card.get(cardId), labels: labels.map((x) => label.get(x)) })),
    statements: d.statements.map(({ id, cardId, ...r }) => ({ ...r, card: card.get(cardId) })),
  };
}

(async () => {
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = 'http://127.0.0.1:' + server.address().port;
  let r;
  assert.equal((await call('GET', '/api/export/backup.json')).status, 401);
  assert.equal((await call('POST', '/api/import', {})).status, 401);
  assert.equal((await call('POST', '/api/auth/setup', { pin: '482915' })).status, 201);

  // realistic data; a deleted first card and label make sure stored ids are not simply 1..n
  const gone = await create('/api/cards', { name: 'Old card' });
  assert.equal((await call('DELETE', '/api/cards/' + gone)).status, 200);
  const bca = await create('/api/cards', { name: 'BCA Visa', issuer: 'BCA', last4: '0123', limit: 50000000, closeDay: 25, dueDay: 15, fee: 250000 });
  const man = await create('/api/cards', { name: 'Mandiri “Platinum”' });
  let L = (await call('GET', '/api/data')).json.labels.map((x) => x.id);
  assert.equal((await call('DELETE', '/api/labels/' + L.shift())).status, 200);
  L.push(await create('/api/labels', { name: 'Liburan', color: '#0F766E' }));
  const pets = await create('/api/categories', { name: 'Pets' });
  await create('/api/transactions', { cardId: bca, date: '2026-10-20', desc: 'Superindo', cat: 'Groceries', type: 'Purchase', amount: 250000, labels: [L[0], L[2], L[4]] });
  await create('/api/transactions', { cardId: man, date: '2026-10-20', desc: 'Same day, later', cat: 'Pets', type: 'Purchase', amount: 1, labels: [L[4]] });
  await create('/api/transactions', { cardId: man, date: '2026-10-19', desc: '=Refund, "quoted" 🐈', cat: 'Other', type: 'Refund', amount: 5000 });
  assert.equal((await call('DELETE', '/api/categories/' + pets)).status, 200); // transactions may keep a removed category
  const st = await create('/api/statements', { cardId: bca, stmtDate: '2026-10-01', dueDate: '2026-10-20', stmtBal: 1000000, minDue: 50000 });
  await create('/api/statements', { cardId: man, stmtDate: '2026-10-02', dueDate: '2026-10-20', stmtBal: 700000, minDue: 0 });
  assert.equal((await call('POST', `/api/statements/${st}/pay`, { amount: 400000, date: '2026-10-10' })).status, 200);
  assert.equal((await call('POST', `/api/statements/${st}/pay`, { amount: 1e13, date: '2026-10-11' })).status, 200); // paid total above the single-amount limit

  // download
  r = await call('GET', '/api/export/backup.json');
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('cache-control'), 'no-store');
  assert.match(r.headers.get('content-disposition'), /^attachment; filename="kartukredit-tracker-backup-\d{4}-\d{2}-\d{2}\.json"$/);
  const file = r.json, text = r.text;
  assert.equal(text, JSON.stringify(file, null, 2));
  assert.deepEqual([file.app, file.version, Object.keys(file), Object.keys(file.data)],
    ['kartukredit-tracker', 1, ['app', 'version', 'exported', 'data'], ['cards', 'categories', 'labels', 'transactions', 'statements', 'limitGroups', 'installments']]);
  assert.equal(new Date(file.exported).toISOString(), file.exported);
  const raw = new (require('node:sqlite').DatabaseSync)(process.env.DB_PATH);
  const u = raw.prepare('SELECT * FROM users').get();
  for (const secret of [u.salt, u.pass_hash, '482915', cookie.split('=')[1], raw.prepare('SELECT token_hash AS h FROM sessions').get().h]) assert.ok(!text.includes(secret));
  assert.doesNotMatch(text, /salt|hash|session|username|"pin/i);
  const before = await view();
  assert.equal(before.transactions.length, 5);

  // restore over different data, then export again: same data, same display order, no extra Payment transactions
  assert.equal((await call('POST', '/api/reset')).status, 200);
  await create('/api/cards', { name: 'Replaced by the restore' });
  await create('/api/categories', { name: 'Also replaced' });
  r = await call('POST', '/api/import', text); assert.equal(r.status, 200, r.text);
  assert.deepEqual(await view(), before); // also proves the session is still valid
  const again = (await call('GET', '/api/export/backup.json')).json;
  assert.deepEqual(normal(again.data), normal(file.data));
  assert.equal((await call('POST', '/api/import', again)).status, 200); // restoring twice does not duplicate
  assert.deepEqual(await view(), before);
  assert.deepEqual({ ...raw.prepare('SELECT * FROM users').get() }, { ...u });

  // rejected files never change anything
  const reject = async (body, message, status = 400) => {
    const x = await call('POST', '/api/import', body);
    assert.equal(x.status, status, `${message}: ${x.text.slice(0, 200)}`);
    assert.equal(x.json.error, message);
    assert.deepEqual(await view(), before);
  };
  const NOT = 'This file is not a Kartu Kredit Tracker backup.';
  const edit = (fn) => { const f = structuredClone(file); fn(f.data, f); return f; };
  await reject({}, NOT);
  await reject('[]', NOT);
  await reject('null', NOT);
  await reject('{', 'Invalid JSON');
  await reject(edit((d, f) => { f.app = 'balance-sheet'; }), NOT);
  await reject(edit((d, f) => { f.version = 2; }), NOT);
  await reject(edit((d, f) => { f.data = null; }), NOT);
  await reject(edit((d, f) => { f.data = []; }), NOT);
  // limitGroups and installments are optional and covered by limit-groups.test.js and installments.test.js
  for (const [k, kind] of Object.entries({ cards: 'Card', categories: 'Category', labels: 'Label', transactions: 'Transaction', statements: 'Statement' })) {
    await reject(edit((d) => { delete d[k]; }), NOT);
    await reject(edit((d) => { d[k] = { length: 1 }; }), NOT);
    for (const junk of [null, 7, 'x', []]) await reject(edit((d) => { d[k][1] = junk; }), `${kind} 2 in the backup is not valid.`);
  }
  await reject(edit((d) => { d.cards[1].name = ' '; }), 'Card 2 in the backup: Card name is required');
  await reject(edit((d) => { d.cards[0].closeDay = { valueOf: 1, toString: 1 }; }), 'Card 1 in the backup: Closing day must be between 1 and 31');
  await reject(edit((d) => { d.cards[1].id = d.cards[0].id; }), 'Card 2 in the backup: ID is used more than once');
  await reject(edit((d) => { delete d.cards[0].id; }), 'Card 1 in the backup: ID is not valid');
  await reject(edit((d) => { d.categories[2].name = d.categories[0].name.toUpperCase(); }), 'Category 3 in the backup: That category already exists');
  await reject(edit((d) => { d.labels[1].name = d.labels[0].name.toLowerCase(); }), 'Label 2 in the backup: That label already exists');
  await reject(edit((d) => { d.labels[0].color = 'red;background:url(x)'; }), 'Label 1 in the backup: Choose one of the label colors');
  await reject(edit((d) => { d.labels[1].id = d.labels[0].id; }), 'Label 2 in the backup: ID is used more than once');
  await reject(edit((d) => { d.labels = Array.from({ length: 21 }, (_, i) => ({ id: i + 1, name: 'L' + i, color: '#2F5FD0' })); }), 'Label 21 in the backup: You can have up to 20 labels');
  await reject(edit((d) => { d.labels[0].name = 'a\0b'; d.labels[1].name = 'a\0c'; }), NOT); // equal to SQLite NOCASE only
  await reject(edit((d) => { d.transactions[2].amount = ''; }), 'Transaction 3 in the backup: Amount must be a positive number');
  await reject(edit((d) => { d.transactions[4].cardId = 999; }), 'Transaction 5 in the backup: Card is not in the backup');
  await reject(edit((d) => { d.transactions[0].labels = [999]; }), 'Transaction 1 in the backup: Label is not in the backup');
  await reject(edit((d) => { d.transactions[0].labels = [{ valueOf: 1, toString: 1 }]; }), 'Transaction 1 in the backup: Label is not in the backup');
  await reject(edit((d) => { d.transactions[0].labels = d.labels.slice(0, 4).map((x) => x.id); }), 'Transaction 1 in the backup: A transaction can have up to 3 labels');
  await reject(edit((d) => { d.statements[0].cardId = null; }), 'Statement 1 in the backup: Card is not in the backup');
  await reject(edit((d) => { delete d.statements[0].paid; }), 'Statement 1 in the backup: Paid amount must be a positive number');
  await reject(edit((d) => { d.statements[0].paidDate = '2026-02-30'; }), 'Statement 1 in the backup: Payment date must be a valid date');

  // same write protection as other endpoints
  assert.equal((await call('POST', '/api/import', text, { 'X-Requested-With': '' })).status, 403);
  assert.equal((await call('POST', '/api/import', text, { Origin: 'http://evil.example' })).status, 403);

  // only this route accepts large bodies
  const pad = (n) => JSON.stringify({ ...file, pad: 'x'.repeat(n) });
  assert.equal((await call('POST', '/api/cards', pad(1_100_000))).status, 413);
  assert.equal((await call('POST', '/api/import', pad(1_100_000))).status, 200);
  await reject(pad(20 * 1024 * 1024), 'Request too large', 413);

  // a backup without labels, or with nothing at all, restores as such: default labels are not added back
  raw.prepare('UPDATE users SET labels_seeded = 0').run();
  r = await call('POST', '/api/import', { ...file, data: { cards: [], categories: [], labels: [], transactions: [], statements: [] } });
  assert.equal(r.status, 200);
  assert.deepEqual(await view(), { cards: [], categories: [], labels: [], transactions: [], statements: [] });

  // the PIN is unchanged
  cookie = '';
  assert.equal((await call('POST', '/api/auth/login', { pin: '482915' })).status, 200);
  raw.close();
  console.log('All import tests passed');
  server.close(); process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
