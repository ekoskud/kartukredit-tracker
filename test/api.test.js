'use strict';
// End-to-end API test. Uses a throwaway database. Run: npm test
const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), assert = require('node:assert/strict');
process.env.DB_PATH = path.join(os.tmpdir(), 'kk-test-' + Date.now() + '.db');
const { server, versionedIndexHtml } = require('../server.js');

let base, cookie = '';
async function call(method, p, body, extra = {}) {
  const r = await fetch(base + p, { method, headers: { 'X-Requested-With': 'fetch', 'Content-Type': 'application/json', cookie, ...extra }, body: body ? JSON.stringify(body) : undefined });
  const sc = r.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0];
  const text = await r.text(); let json; try { json = JSON.parse(text); } catch { json = text; }
  return { status: r.status, json };
}
// fetch() ignores a custom Host header, so Host checks use node:http directly.
function rawStatus(base, p, host, { method = 'GET', headers = {}, body } = {}) {
  const u = new URL(base);
  return new Promise((resolve, reject) => {
    const req = require('node:http').request({ hostname: u.hostname, port: u.port, path: p, method, headers: { Host: host, ...headers } }, (res) => { res.resume(); resolve(res.statusCode); });
    req.on('error', reject);
    req.end(body);
  });
}
(async () => {
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = 'http://127.0.0.1:' + server.address().port;
  let r;
  assert.equal((await call('GET', '/api/data')).status, 401);
  // first run: no PIN yet, so the app asks to create one
  assert.equal((await call('GET', '/api/config')).json.auth, 'create');
  assert.equal((await call('GET', '/api/config')).json.hubUrl, undefined); // no hub link unless HUB_URL is set
  assert.equal((await call('POST', '/api/auth/login', { pin: '482915' })).status, 409);
  assert.equal((await call('POST', '/api/auth/setup', { pin: '1234' })).status, 400);
  assert.equal((await call('POST', '/api/auth/setup', { pin: '12345a' })).status, 400);
  r = await fetch(base + '/api/auth/setup', { method: 'POST', headers: { 'X-Requested-With': 'fetch', 'Content-Type': 'application/json' }, body: JSON.stringify({ pin: '482915' }) });
  assert.equal(r.status, 201);
  const setupCookie = r.headers.get('set-cookie'); cookie = setupCookie.split(';')[0];
  assert.equal((await call('GET', '/api/config')).json.auth, 'pin');
  const owner = cookie; cookie = '';
  assert.equal((await call('POST', '/api/auth/setup', { pin: '111111' })).status, 409); // nobody can create a second account
  cookie = owner;
  assert.equal((await call('POST', '/api/cards', { name: 'X' }, { 'X-Requested-With': '' })).status, 403);
  r = await call('POST', '/api/cards', { name: 'BCA Visa', issuer: 'BCA', last4: '1234', limit: 50000000, closeDay: 25, dueDay: 15, fee: 0 });
  assert.equal(r.status, 201); const card = r.json.id;
  assert.equal((await call('POST', '/api/cards', { name: '', limit: 1 })).status, 400);
  r = await call('POST', '/api/transactions', { cardId: card, date: '2026-10-20', desc: 'Superindo', cat: 'Groceries', type: 'Purchase', amount: 250000 });
  assert.equal(r.status, 201); const txid = r.json.id;
  assert.equal((await call('POST', '/api/transactions', { cardId: card, date: '2026-13-40', desc: 'x', cat: 'y', type: 'Purchase', amount: 1 })).status, 400);
  assert.equal((await call('POST', '/api/transactions', { cardId: card, date: '2026-10-20', desc: 'x', cat: 'y', type: 'Gift', amount: 1 })).status, 400);
  assert.equal((await call('POST', '/api/transactions', { cardId: card, date: '2026-10-20', desc: 'x', cat: 'y', type: 'Purchase', amount: -5 })).status, 400);
  assert.equal((await call('PUT', '/api/transactions/' + txid, { cardId: card, date: '2026-10-21', desc: 'Superindo 2', cat: 'Groceries', type: 'Purchase', amount: 300000 })).status, 200);
  r = await call('POST', '/api/statements', { cardId: card, stmtDate: '2026-10-01', dueDate: '2026-10-20', stmtBal: 1000000, minDue: 50000 });
  assert.equal(r.status, 201); const st = r.json.id;
  assert.equal((await call('POST', `/api/statements/${st}/pay`, { amount: 400000, date: '2026-10-10' })).status, 200);
  assert.equal((await call('POST', '/api/statements', { cardId: card, stmtDate: '2026-10-20', dueDate: '2026-10-01', stmtBal: 1000, minDue: 0 })).status, 400);
  assert.equal((await call('POST', '/api/statements', { cardId: card, stmtDate: '2026-10-01', dueDate: '2026-10-20', stmtBal: 1000, minDue: 5000 })).status, 400);
  assert.equal((await call('POST', '/api/transactions', { cardId: card, date: '2026-10-20', desc: 'x', cat: 'y', type: 'Purchase', amount: 0 })).status, 400);
  r = await call('GET', '/api/data');
  assert.equal(r.json.cards.length, 1);
  assert.equal(r.json.transactions.length, 2);
  assert.equal(r.json.transactions.find((t) => t.type === 'Payment').amount, 400000);
  assert.equal(r.json.statements[0].paid, 400000);
  assert.equal(r.json.categories.length, 14);
  assert.equal((await call('POST', '/api/categories', { name: 'Pets' })).status, 201);
  assert.equal((await call('POST', '/api/categories', { name: 'pets' })).status, 409);
  r = await call('GET', '/api/export.csv'); assert.equal(r.status, 200); assert.match(r.json, /Superindo 2/);
  assert.equal((await call('POST', '/api/transactions', { cardId: card, date: '2026-10-23', desc: '=HYPERLINK("http://x")', cat: 'Other', type: 'Purchase', amount: 1 })).status, 201);
  r = await call('GET', '/api/export.csv'); assert.match(r.json, /"'=HYPERLINK/);
  // hardening regressions
  assert.equal((await call('POST', '/api/transactions', { cardId: card, date: '2026-02-30', desc: 'x', cat: 'y', type: 'Purchase', amount: 1 })).status, 400);
  const nullBody = await fetch(base + '/api/cards', { method: 'POST', headers: { 'X-Requested-With': 'fetch', 'Content-Type': 'application/json', cookie }, body: 'null' });
  assert.equal(nullBody.status, 400);
  assert.equal((await call('GET', '/api/data', undefined, { cookie: 'kk_sid=%E0%A4%A' })).status, 401);

  // labels
  r = await call('GET', '/api/data');
  assert.equal(r.json.labels.length, 5);
  const L = r.json.labels.map((l) => l.id);
  r = await call('POST', '/api/transactions', { cardId: card, date: '2026-10-22', desc: 'Labelled', cat: 'Other', type: 'Purchase', amount: 1000, labels: [L[0], L[1], L[2]] });
  assert.equal(r.status, 201); const ltx = r.json.id;
  assert.equal((await call('POST', '/api/transactions', { cardId: card, date: '2026-10-22', desc: 'Too many', cat: 'Other', type: 'Purchase', amount: 1, labels: [L[0], L[1], L[2], L[3]] })).status, 400);
  assert.equal((await call('POST', '/api/transactions', { cardId: card, date: '2026-10-22', desc: 'Bad label', cat: 'Other', type: 'Purchase', amount: 1, labels: [999999] })).status, 400);
  r = await call('GET', '/api/data');
  assert.deepEqual(r.json.transactions.find((t) => t.id === ltx).labels, [L[0], L[1], L[2]]);
  assert.deepEqual(r.json.transactions.find((t) => t.id === txid).labels, []);
  // bulk: tx with 3 labels is skipped when adding a 4th, the other one is updated
  r = await call('POST', '/api/transactions/labels', { ids: [txid, ltx], add: [L[3]] });
  assert.equal(r.status, 200); assert.equal(r.json.updated, 1); assert.equal(r.json.skipped, 1);
  r = await call('POST', '/api/transactions/labels', { ids: [txid, ltx], remove: [L[0]] });
  assert.equal(r.json.updated, 1);
  assert.equal((await call('POST', '/api/transactions/labels', { ids: [txid] })).status, 400);
  assert.equal((await call('POST', '/api/labels', { name: 'Holiday', color: '#0F766E' })).status, 201);
  assert.equal((await call('POST', '/api/labels', { name: 'holiday', color: '#0F766E' })).status, 409);
  assert.equal((await call('POST', '/api/labels', { name: 'Evil', color: 'red;background:url(x)' })).status, 400);
  r = await call('PUT', '/api/transactions/' + ltx, { cardId: card, date: '2026-10-22', desc: 'Labelled', cat: 'Other', type: 'Purchase', amount: 1000, labels: [L[4]] });
  assert.equal(r.status, 200);
  assert.deepEqual((await call('GET', '/api/data')).json.transactions.find((t) => t.id === ltx).labels, [L[4]]);
  // deleting a label removes it from transactions
  assert.equal((await call('DELETE', '/api/labels/' + L[4])).status, 200);
  assert.deepEqual((await call('GET', '/api/data')).json.transactions.find((t) => t.id === ltx).labels, []);

  // PDF export
  const pdfRes = await fetch(base + '/api/export.pdf', { method: 'POST', headers: { 'X-Requested-With': 'fetch', 'Content-Type': 'application/json', cookie }, body: JSON.stringify({ ids: [ltx, txid] }) });
  assert.equal(pdfRes.status, 200);
  assert.equal(pdfRes.headers.get('content-type'), 'application/pdf');
  const pdfBuf = Buffer.from(await pdfRes.arrayBuffer());
  assert.equal(pdfBuf.subarray(0, 5).toString(), '%PDF-');
  assert.match(pdfBuf.subarray(-6).toString(), /%%EOF/);
  assert.equal((await call('POST', '/api/export.pdf', { ids: [] })).status, 400);
  assert.equal((await call('POST', '/api/export.pdf', { ids: [999999] })).status, 400);
  r = await call('GET', '/api/export.csv'); assert.match(r.json, /Labels/);
  r = await call('GET', '/api/export.csv?lang=id'); assert.match(r.json, /Tanggal,Kartu,Keterangan/);
  assert.equal((await call('POST', '/api/export.pdf', { ids: [txid], lang: 'id' })).status, 200);

  assert.equal((await call('POST', '/api/demo')).status, 400); // sample data only for empty accounts

  // unlock with PIN only, wrong PIN, PIN change, logout
  cookie = '';
  assert.equal((await call('POST', '/api/auth/login', { pin: '000000' })).status, 401);
  assert.equal((await call('POST', '/api/auth/login', { pin: '482915' })).status, 200);
  assert.equal((await call('POST', '/api/auth/pin', { current: '111111', next: '615243' })).status, 403);
  assert.equal((await call('POST', '/api/auth/pin', { current: '482915', next: '61524' })).status, 400);
  assert.equal((await call('POST', '/api/auth/pin', { current: '482915', next: '615243' })).status, 200);
  assert.equal((await call('DELETE', '/api/cards/' + card)).status, 200);
  assert.equal((await call('GET', '/api/data')).json.transactions.length, 0); // cascade
  assert.equal((await call('POST', '/api/auth/logout')).status, 200);
  cookie = '';
  assert.equal((await call('GET', '/api/data')).status, 401);
  assert.equal((await call('POST', '/api/auth/login', { pin: '482915' })).status, 401);
  assert.equal((await call('POST', '/api/auth/login', { pin: '615243' })).status, 200);
  cookie = '';

  // upgrade from password sign-in: old password once + new PIN, then PIN only
  const { DatabaseSync } = require('node:sqlite'), crypto = require('node:crypto');
  const raw = new DatabaseSync(process.env.DB_PATH), salt = 'legacysalt';
  raw.prepare('UPDATE users SET salt = ?, pass_hash = ?, pin_set = 0').run(salt, crypto.scryptSync('old password 1', salt, 64).toString('hex'));
  raw.close();
  assert.equal((await call('GET', '/api/config')).json.auth, 'migrate');
  assert.equal((await call('POST', '/api/auth/login', { pin: '615243' })).status, 409);
  assert.equal((await call('POST', '/api/auth/setup', { current: 'wrong', pin: '908172' })).status, 401);
  assert.equal((await call('POST', '/api/auth/setup', { current: 'old password 1', pin: '908172' })).status, 200);
  assert.equal((await call('GET', '/api/data')).status, 200);
  assert.equal((await call('GET', '/api/config')).json.auth, 'pin');
  cookie = '';
  assert.equal((await call('POST', '/api/auth/setup', { current: 'old password 1', pin: '111111' })).status, 409);
  assert.equal((await call('POST', '/api/auth/login', { pin: '908172' })).status, 200);
  const ownerCookie = cookie;

  // brute-force protection on PIN guesses
  cookie = '';
  for (let i = 0; i < 5; i++) assert.equal((await call('POST', '/api/auth/login', { pin: String(100000 + i) })).status, 401);
  assert.equal((await call('POST', '/api/auth/login', { pin: '908172' })).status, 429);
  // localhost hardening: own cookie name, whole rupiah, host allowlist, same-origin writes
  assert.match(setupCookie, /^kk_sid=[0-9a-f]{64};/);
  assert.match(setupCookie, /HttpOnly/); assert.match(setupCookie, /SameSite=Strict/); assert.match(setupCookie, /Secure/);
  cookie = ownerCookie;
  r = await call('POST', '/api/cards', { name: 'Frac', limit: 1000.5 }); assert.equal(r.status, 400); assert.match(r.json.error, /whole number/);
  r = await call('POST', '/api/cards', { name: 'X' }, { Origin: 'http://localhost:1' }); assert.equal(r.status, 403);
  r = await call('POST', '/api/cards', { name: 'Same origin' }, { Origin: base }); assert.equal(r.status, 201);
  const port = new URL(base).port;
  assert.equal(await rawStatus(base, '/api/config', 'evil.example:' + port), 421);
  assert.equal(await rawStatus(base, '/', 'evil.example'), 421);
  assert.equal(await rawStatus(base, '/api/auth/setup', 'evil.example:' + port, { method: 'POST', headers: { 'X-Requested-With': 'fetch', 'Content-Type': 'application/json', Origin: 'http://evil.example:' + port }, body: '{"pin":"111111"}' }), 421);
  assert.equal(await rawStatus(base, '/api/health', 'localhost:' + port), 200);
  cookie = '';
  // static
  r = await fetch(base + '/'); assert.equal(r.status, 200);
  const html = await r.text();
  for (const a of ['style.css', 'shared.css', 'app.css', 'theme.js', 'privacy.js', 'i18n.js', 'update.js', 'strings.js', 'app.js']) assert.match(html, new RegExp(`"\\./${a.replace('.', '\\.')}\\?v=[0-9a-f]{10}"`));
  assert.equal(r.headers.get('cache-control'), 'no-cache');
  // build id: same as the meta tag, no sign-in and no X-Requested-With needed, never touches a session
  r = await fetch(base + '/api/version'); assert.equal(r.status, 200);
  assert.equal(r.headers.get('cache-control'), 'no-store');
  const version = await r.json();
  assert.deepEqual(Object.keys(version), ['build']);
  assert.match(version.build, /^[0-9a-f]{10}$/);
  assert.deepEqual([...html.matchAll(/<meta name="suite-build" content="([^"]*)">/g)].map((m) => m[1]), [version.build]);
  const sdb = new DatabaseSync(process.env.DB_PATH);
  const sessions = () => sdb.prepare('SELECT * FROM sessions ORDER BY token_hash').all();
  const sessionsBefore = sessions(); assert.ok(sessionsBefore.length);
  r = await fetch(base + '/api/version', { headers: { cookie: ownerCookie } }); assert.equal(r.status, 200);
  assert.equal(r.headers.get('set-cookie'), null);
  assert.deepEqual(sessions(), sessionsBefore);
  sdb.close();
  r = await fetch(base + '/api/health'); assert.deepEqual(await r.json(), { ok: true });
  // ... and it changes only when a front-end file changes
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kk-build-'));
  fs.cpSync(path.join(__dirname, '..', 'public'), dir, { recursive: true });
  const builds = new Set([versionedIndexHtml(dir).build, versionedIndexHtml(dir).build, version.build]);
  assert.equal(builds.size, 1);
  for (const f of ['app.js', 'update.js', 'shared.css', 'index.html']) { fs.appendFileSync(path.join(dir, f), '\n'); builds.add(versionedIndexHtml(dir).build); }
  assert.equal(builds.size, 5);
  fs.rmSync(dir, { recursive: true, force: true });
  r = await fetch(base + '/app.js?v=whatever'); assert.equal(r.status, 200); assert.match(r.headers.get('content-type'), /javascript/);
  r = await fetch(base + '/..%2fserver.js'); assert.notEqual(r.status, 200);
  r = await fetch(base + '/%E0%A4%A'); assert.equal(r.status, 400);
  r = await fetch(base + '/fonts/geist.woff2'); assert.equal(r.headers.get('content-type'), 'font/woff2');
  console.log('All API tests passed');
  server.close(); process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
