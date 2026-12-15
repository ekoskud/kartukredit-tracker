'use strict';
// Shared credit limits: migration, API rules, backup round trip. Uses a throwaway database. Run: npm test
const os = require('node:os'), fs = require('node:fs'), path = require('node:path'), assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kk-groups-'));
process.env.DB_PATH = path.join(dir, 'tracker.db');

// A database made before shared limits existed (the tables the migration touches).
const raw = new DatabaseSync(process.env.DB_PATH);
raw.exec(`
CREATE TABLE users (id INTEGER PRIMARY KEY AUTOINCREMENT, username TEXT NOT NULL UNIQUE COLLATE NOCASE, salt TEXT NOT NULL, pass_hash TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')));
CREATE TABLE cards (id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, name TEXT NOT NULL, issuer TEXT NOT NULL DEFAULT '',
  last4 TEXT NOT NULL DEFAULT '', credit_limit REAL NOT NULL DEFAULT 0, close_day INTEGER, due_day INTEGER, annual_fee REAL NOT NULL DEFAULT 0);
`);
const { server } = require('../server.js');

let base, cookie = '';
async function call(method, p, body) {
  const r = await fetch(base + p, { method, headers: { 'X-Requested-With': 'fetch', 'Content-Type': 'application/json', cookie }, body: body === undefined ? undefined : JSON.stringify(body) });
  const sc = r.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0];
  return { status: r.status, json: await r.json() };
}
const ok = async (method, p, body) => { const r = await call(method, p, body); assert.ok(r.status < 300, `${method} ${p}: ${r.status} ${JSON.stringify(r.json)}`); return r.json; };
const fails = async (status, message, method, p, body) => {
  const before = await state(), r = await call(method, p, body);
  assert.deepEqual([r.status, r.json.error], [status, message]);
  assert.deepEqual(await state(), before); // rejected requests change nothing
};
// { groups: [name, limit, [card names]], own: { card: own limit } }
async function state() {
  const d = await ok('GET', '/api/data');
  return {
    groups: d.limitGroups.map((g) => [g.name, g.limit, d.cards.filter((c) => c.limitGroupId === g.id).map((c) => c.name)]),
    own: Object.fromEntries(d.cards.map((c) => [c.name, c.limit])),
  };
}
const groups = async () => (await state()).groups;

(async () => {
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = 'http://127.0.0.1:' + server.address().port;
  assert.equal((await call('POST', '/api/limit-groups', {})).status, 401);
  await ok('POST', '/api/auth/setup', { pin: '482915' });

  const card = async (name, limit, more) => (await ok('POST', '/api/cards', { name, limit, ...more })).id;
  const a = await card('A', 30), b = await card('B', 0), c = await card('C', 50), d = await card('D', 70);
  assert.deepEqual((await ok('GET', '/api/data')).cards.map((x) => x.limitGroupId), [null, null, null, null]);

  // validation
  const good = { name: 'Mandiri', limit: 100, cardIds: [a, b] };
  const bad = (message, change, status = 400) => fails(status, message, 'POST', '/api/limit-groups', { ...good, ...change });
  await bad('Shared limit name is required', { name: '  ' });
  await bad('Shared limit name must be text', { name: 7 });
  await bad('Shared limit name is too long', { name: 'x'.repeat(41) });
  for (const limit of [undefined, null, '', -1, 'x', {}, 1e14]) await bad('Shared limit must be a positive number', { limit });
  await bad('Shared limit must be a whole number of rupiah', { limit: 1.5 });
  await bad('Shared limit must be more than zero', { limit: 0 });
  for (const cardIds of [undefined, null, 'ab', {}, [], [a], [a, a]]) await bad('Choose at least two cards', { cardIds });
  for (const x of [999, String(b), null, true, 1.5, 1e300, { valueOf: 1, toString: 1 }, [b]]) await bad('Choose one of your cards', { cardIds: [a, x] });

  // create, unique name (case-insensitive), update
  const g1 = (await ok('POST', '/api/limit-groups', { ...good, name: ' Mandiri ' })).id;
  assert.deepEqual(await state(), { groups: [['Mandiri', 100, ['A', 'B']]], own: { A: 30, B: 0, C: 50, D: 70 } });
  await bad('A shared limit with that name already exists', { name: 'MANDIRI', cardIds: [c, d] }, 409);
  await ok('PUT', '/api/limit-groups/' + g1, { name: 'mandiri', limit: 120, cardIds: [b, c] }); // renaming to itself is fine; A leaves
  assert.deepEqual(await groups(), [['mandiri', 120, ['B', 'C']]]);
  await fails(404, 'Shared limit not found', 'PUT', '/api/limit-groups/999', good);
  await fails(404, 'Shared limit not found', 'DELETE', '/api/limit-groups/999');
  await fails(400, 'Choose at least two cards', 'PUT', '/api/limit-groups/' + g1, { ...good, cardIds: [b] });
  // moving one card keeps the other group; moving the last one removes it
  const g2 = (await ok('POST', '/api/limit-groups', { name: 'BCA', limit: 200, cardIds: [a, b] })).id;
  assert.deepEqual(await groups(), [['mandiri', 120, ['C']], ['BCA', 200, ['A', 'B']]]);
  await fails(409, 'A shared limit with that name already exists', 'PUT', '/api/limit-groups/' + g2, { name: 'Mandiri', limit: 1, cardIds: [a, b] });
  await ok('PUT', '/api/limit-groups/' + g2, { name: 'BCA', limit: 200, cardIds: [a, b, c] });
  assert.deepEqual(await groups(), [['BCA', 200, ['A', 'B', 'C']]]);

  // card create/update: absent keeps the group, null leaves it, the own limit is kept
  await ok('PUT', '/api/cards/' + a, { name: 'A', limit: 31 });
  assert.deepEqual((await state()).groups[0][2], ['A', 'B', 'C']);
  for (const limitGroupId of [999, g1, '', 'x', String(g2), true, {}, []]) {
    await fails(400, 'Choose one of your shared limits', 'PUT', '/api/cards/' + a, { name: 'Changed', limit: 1, limitGroupId });
    await fails(400, 'Choose one of your shared limits', 'POST', '/api/cards', { name: 'New', limit: 1, limitGroupId });
  }
  await ok('PUT', '/api/cards/' + a, { name: 'A', limit: 31, limitGroupId: null });
  await ok('PUT', '/api/cards/' + d, { name: 'D', limit: 70, limitGroupId: g2 });
  const e = await card('E', 0, { limitGroupId: g2 });
  assert.deepEqual(await state(), { groups: [['BCA', 200, ['B', 'C', 'D', 'E']]], own: { A: 31, B: 0, C: 50, D: 70, E: 0 } });
  // deleting cards: a group of one stays, an empty one goes
  await ok('DELETE', '/api/cards/' + e); await ok('DELETE', '/api/cards/' + d); await ok('DELETE', '/api/cards/' + c);
  assert.deepEqual(await groups(), [['BCA', 200, ['B']]]);

  // backup round trip with a one-card group
  const f = await card('F', 5), h = await card('H', 6);
  await ok('POST', '/api/limit-groups', { name: 'Two', limit: 300, cardIds: [f, h] });
  const file = await ok('GET', '/api/export/backup.json'), before = await state();
  await ok('POST', '/api/reset');
  assert.deepEqual(await state(), { groups: [], own: {} });
  await card('Replaced', 1);
  await ok('POST', '/api/import', file);
  assert.deepEqual(await state(), before);
  await ok('POST', '/api/import', await ok('GET', '/api/export/backup.json'));
  assert.deepEqual(await state(), before);

  const edit = (fn) => { const x = structuredClone(file); fn(x.data); return x; };
  const reject = (message, fn) => fails(400, message, 'POST', '/api/import', edit(fn));
  const NOT = 'This file is not a Kartu Kredit Tracker backup.';
  await reject(NOT, (x) => { x.limitGroups = null; });
  await reject(NOT, (x) => { x.limitGroups = { length: 1 }; });
  await reject('Shared limit 2 in the backup is not valid.', (x) => { x.limitGroups[1] = null; });
  await reject('Shared limit 1 in the backup: ID is not valid', (x) => { delete x.limitGroups[0].id; });
  await reject('Shared limit 2 in the backup: ID is used more than once', (x) => { x.limitGroups[1].id = x.limitGroups[0].id; });
  await reject('Shared limit 2 in the backup: A shared limit with that name already exists', (x) => { x.limitGroups[1].name = 'bca'; });
  await reject('Shared limit 1 in the backup: Shared limit must be more than zero', (x) => { x.limitGroups[0].limit = 0; });
  await reject('Shared limit 1 in the backup: Shared limit name is too long', (x) => { x.limitGroups[0].name = 'x'.repeat(41); });
  await reject('Shared limit 1 in the backup: No card in the backup uses this shared limit', (x) => { x.cards.find((y) => y.limitGroupId === x.limitGroups[0].id).limitGroupId = null; });
  await reject('Card 1 in the backup: Shared limit is not in the backup', (x) => { x.cards[0].limitGroupId = 999; });
  await reject('Card 1 in the backup: Shared limit is not in the backup', (x) => { x.limitGroups = []; x.cards[0].limitGroupId = 1; });

  // a file made before shared limits existed: no groups
  await ok('POST', '/api/import', edit((x) => { delete x.limitGroups; x.cards.forEach((y) => delete y.limitGroupId); }));
  assert.deepEqual(await state(), { groups: [], own: before.own });

  // stop sharing: cards stay, with their own limits
  const ids = (await ok('GET', '/api/data')).cards.map((x) => x.id);
  const g3 = (await ok('POST', '/api/limit-groups', { name: 'All', limit: 9, cardIds: ids })).id;
  await ok('DELETE', '/api/limit-groups/' + g3);
  assert.deepEqual(await state(), { groups: [], own: before.own });

  // another user's cards and groups are out of reach
  raw.exec(`PRAGMA foreign_keys = ON; INSERT INTO users (id, username, salt, pass_hash) VALUES (77, 'other', '', ''); INSERT INTO limit_groups (id, user_id, name, credit_limit) VALUES (77, 77, 'Other', 5);
    INSERT INTO cards (id, user_id, name, limit_group_id) VALUES (77, 77, 'Other', 77);`);
  await fails(400, 'Choose one of your cards', 'POST', '/api/limit-groups', { ...good, cardIds: [ids[0], 77] });
  await fails(404, 'Shared limit not found', 'DELETE', '/api/limit-groups/77');
  await fails(404, 'Shared limit not found', 'PUT', '/api/limit-groups/77', { ...good, cardIds: ids });
  await fails(400, 'Choose one of your shared limits', 'PUT', '/api/cards/' + ids[0], { name: 'A', limitGroupId: 77 });
  await ok('POST', '/api/reset');
  assert.equal(raw.prepare('SELECT COUNT(*) AS n FROM limit_groups').get().n, 1);

  // the migration can run again; it removes groups an older release left without cards
  raw.exec("INSERT INTO limit_groups (user_id, name, credit_limit) VALUES (77, 'Empty', 5)");
  delete require.cache[require.resolve('../server.js')];
  require('../server.js');
  assert.deepEqual(raw.prepare('SELECT name FROM limit_groups').all().map((r) => r.name), ['Other']);
  raw.close();
  console.log('All shared limit tests passed');
  server.close(); fs.rmSync(dir, { recursive: true, force: true }); process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
