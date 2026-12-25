'use strict';
/**
 * API hygiene: the access log never carries secrets, errors do not reveal whether a record exists in another restaurant,
 * every API answer is no-store, and the static site ships no source maps / has a security.txt.   node --test test/securityApiHygiene.test.js
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { setup } = require('./helpers/tenants');
const rl = require('../src/middleware/requestLog');
const FRONT = path.join(__dirname, '..', '..', 'frontend');

test('HG-1 access log line: method, path, status, duration, hashed ip - no query string, ids, tokens or bodies', async () => {
  const lines = [];
  const mw = rl.create((l) => lines.push(l), () => true);
  const handlers = {};
  const res = { statusCode: 200, on: (e, f) => { handlers[e] = f; } };
  const tok = 'Zm9vYmFyYmF6cXV4MTIzNDU2Nzg5MDEyMzQ1Njc4OTA';
  mw({ method: 'GET', originalUrl: `/api/staff/0f8fad5b-d9cb-469f-a165-70867728950e/history?token=SECRETVALUE&q=Alice%20Smith&pin=1234`, headers: { authorization: 'Bearer ' + tok, 'x-forwarded-for': '9.9.9.9' }, socket: { remoteAddress: '1.1.1.1' } }, res, () => {});
  handlers.finish();
  assert.strictEqual(lines.length, 1);
  assert.match(lines[0], /^GET \/api\/staff\/:id\/history 200 \d+ms ip#[0-9a-f]{8}$/);
  for (const bad of ['SECRETVALUE', 'Alice', '1234', tok, '0f8fad5b', '9.9.9.9', 'Bearer', '?']) assert.ok(!lines[0].includes(bad), 'log line leaked ' + bad);
  assert.strictEqual(rl.safePath('/api/platform-invite/' + 'a'.repeat(40)), '/api/platform-invite/:token');
});

test('HG-2 access log switch: on in production or REQUEST_LOG=on, off otherwise or with REQUEST_LOG=off', () => {
  assert.strictEqual(rl.enabled({ NODE_ENV: 'production' }), true);
  assert.strictEqual(rl.enabled({ NODE_ENV: 'production', REQUEST_LOG: 'off' }), false);
  assert.strictEqual(rl.enabled({ REQUEST_LOG: 'on' }), true);
  assert.strictEqual(rl.enabled({}), false);
});

test('HG-3 error log: class, code and a scrubbed stack - connection strings, bearer tokens, pins, ids and long values removed', () => {
  const e = new Error('connect failed post' + 'gres://app:Xk29sLq8vZpw3Rt@db.example.net/prod Bearer abc.def.ghi token=SECRETVALUE pin: 4321 user 0f8fad5b-d9cb-469f-a165-70867728950e ' + 'q'.repeat(60));
  e.code = 'ECONNREFUSED';
  const s = rl.describeError(e, { method: 'POST', originalUrl: '/api?password=hunter2' });
  for (const bad of ['Xk29sLq8vZpw3Rt', 'abc.def.ghi', 'SECRETVALUE', '4321', '0f8fad5b', 'q'.repeat(40), 'hunter2']) assert.ok(!s.includes(bad), 'error log leaked ' + bad);
  assert.match(s, /^POST \/api Error \[ECONNREFUSED\]/);
});

let t = null;
test.before(async () => { t = await setup(); });
test.after(async () => { if (t) await t.close(); });

test('HG-4 a record in ANOTHER restaurant looks exactly like a record that does not exist (status and body), on reads and writes', async (tc) => {
  if (!t) return tc.skip('no Postgres');
  const { db, call, uuid } = t;
  const bId = {};
  const R = t.B;
  bId.role = (await call(R.token, 'POST', '/api/roles', { name: 'Role b' })).body;
  bId.role = bId.role.role ? bId.role.role.id : bId.role.id;
  const staff = await call(R.token, 'POST', '/api/staff', { name: 'Staff b', pin: '4321', roleId: bId.role });
  bId.staff = staff.body.user.id;
  bId.tax = (await call(R.token, 'POST', '/api/tax-rates', { name: 'Tax b', percent: 14 })).body.rate.id;
  bId.unit = (await call(R.token, 'POST', '/api/serving-units', { name: 'Unit b' })).body;
  bId.unit = bId.unit.unit ? bId.unit.unit.id : bId.unit.id;
  const cat = uuid(); bId.item = uuid();
  await db.query(`INSERT INTO categories (id, restaurant_id, name) VALUES ($1,$2,'Cat b')`, [cat, R.rid]);
  await db.query(`INSERT INTO items (id, restaurant_id, category_id, name, unit) VALUES ($1,$2,$3,'Item b','bottle')`, [bId.item, R.rid, cat]);
  const recipe = await call(R.token, 'POST', '/api', { action: 'createRecipe', name: 'Recipe b', ingredients: [{ inventoryItemId: bId.item, amount: 4, unit: 'cl' }] });
  bId.recipe = recipe.body.recipe.id;

  const probes = [
    ['GET', (id) => `/api/roles/${id}/permissions`, null, 'role'],
    ['PATCH', (id) => `/api/roles/${id}`, { name: 'x' }, 'role'],
    ['DELETE', (id) => `/api/roles/${id}`, null, 'role'],
    ['GET', (id) => `/api/staff/${id}/history`, null, 'staff'],
    ['PATCH', (id) => `/api/staff/${id}`, { name: 'x' }, 'staff'],
    ['DELETE', (id) => `/api/staff/${id}`, null, 'staff'],
    ['PATCH', (id) => `/api/tax-rates/${id}`, { name: 'x', percent: 1 }, 'tax'],
    ['DELETE', (id) => `/api/tax-rates/${id}`, null, 'tax'],
    ['PUT', (id) => `/api/serving-units/${id}`, { name: 'x' }, 'unit'],
    ['DELETE', (id) => `/api/serving-units/${id}`, null, 'unit'],
    ['GET', (id) => `/api?action=getRecipe&recipeId=${id}`, null, 'recipe'],
    ['POST', () => '/api', (id) => ({ action: 'updateItem', itemId: id, name: 'x' }), 'item'],
    ['POST', () => '/api', (id) => ({ action: 'deleteRecipe', recipeId: id }), 'recipe']
  ];
  const diffs = [];
  for (const [method, pathOf, body, kind] of probes) {
    const other = bId[kind], nope = uuid();
    const mk = (id) => (typeof body === 'function' ? body(id) : body);
    const a = await call(t.A.token, method, pathOf(other), mk(other));
    const b = await call(t.A.token, method, pathOf(nope), mk(nope));
    const strip = (x) => JSON.stringify(x.body).split(other).join('ID').split(nope).join('ID');
    if (a.status !== b.status || strip(a) !== strip(b)) diffs.push(`${method} ${pathOf('ID')}: other=${a.status} ${strip(a).slice(0, 90)} | missing=${b.status} ${strip(b).slice(0, 90)}`);
    assert.ok(!JSON.stringify(a.body).includes('Role b') && !JSON.stringify(a.body).includes('Staff b') && !JSON.stringify(a.body).includes('Recipe b'), 'foreign names must never appear');
  }
  assert.deepStrictEqual(diffs, [], 'foreign ids are distinguishable from missing ids');
});

test('HG-5 no-store on every kind of API answer, and 401s use the same status and code for a missing, malformed and unknown token', async (tc) => {
  if (!t) return tc.skip('no Postgres');
  const hit = async (method, p, token, body) => {
    const r = await fetch(t.base + p, { method, headers: { ...(token ? { Authorization: 'Bearer ' + token } : {}), 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
    const text = await r.text(); let j = null; try { j = JSON.parse(text); } catch (e) { /* not json */ }
    return { status: r.status, cc: r.headers.get('cache-control'), body: j, text };
  };
  const cases = [
    ['authenticated 200', await hit('GET', '/api/config', t.A.token)],
    ['unauthenticated 401', await hit('GET', '/api/roles', null)],
    ['unknown token 401', await hit('GET', '/api/roles', 'f'.repeat(36))],
    ['missing route 404', await hit('GET', '/api/does-not-exist', t.A.token)],
    ['bad json 400', await (async () => { const r = await fetch(t.base + '/api', { method: 'POST', headers: { Authorization: 'Bearer ' + t.A.token, 'Content-Type': 'application/json' }, body: '{oops' }); return { status: r.status, cc: r.headers.get('cache-control') }; })()],
    ['platform 401', await hit('GET', '/api/platform/me', null)],
    ['support 401', await hit('GET', '/api/support/tickets', null)]
  ];
  for (const [name, r] of cases) assert.match(String(r.cc), /no-store/, name + ' must be no-store (got ' + r.cc + ')');
  const none = await hit('GET', '/api/roles', null);
  const bogus = await hit('GET', '/api/roles', 'f'.repeat(36));
  const garbage = await fetch(t.base + '/api/roles', { headers: { Authorization: 'Token abc' } });
  assert.strictEqual(none.status, 401);
  assert.deepStrictEqual([bogus.status, bogus.body.code], [none.status, none.body.code], 'unknown token must look like no token (same status and code)');
  assert.strictEqual(garbage.status, 401);
});

test('HG-6 the static site ships no source maps and no sourceMappingURL, and has a security.txt with the placeholder contact', () => {
  const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? (e.name === 'node_modules' ? [] : walk(path.join(d, e.name))) : [path.join(d, e.name)]));
  const files = walk(FRONT);
  assert.deepStrictEqual(files.filter((f) => /\.map$/.test(f)), []);
  const smu = files.filter((f) => /\.(js|css|html)$/.test(f)).filter((f) => /sourceMappingURL/.test(fs.readFileSync(f, 'utf8')));
  assert.deepStrictEqual(smu, []);
  const sec = fs.readFileSync(path.join(FRONT, '.well-known', 'security.txt'), 'utf8');
  assert.match(sec, /^Contact: mailto:\S+$/m);
  assert.match(sec, /^Expires: \d{4}-\d\d-\d\dT/m);
  assert.match(sec, /PLACEHOLDER/);
  const exp = new Date(sec.match(/^Expires: (\S+)/m)[1]);
  assert.ok(exp > new Date(), 'security.txt Expires is in the past - renew it');
  const v = JSON.parse(fs.readFileSync(path.join(FRONT, 'vercel.json'), 'utf8'));
  const h = v.headers.find((x) => x.source === '/.well-known/security.txt');
  assert.ok(h && h.headers.some((x) => /content-type/i.test(x.key) && /text\/plain/.test(x.value)));
  assert.ok(!files.some((f) => /(^|\/)(\.env|.*\.sql|.*\.dump)$/.test(f)), 'no env files or dumps in the static site');
});
