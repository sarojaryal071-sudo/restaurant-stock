'use strict';
/** With PLATFORM_ADMIN_ENABLED unset/false nothing platform-related exists. node --test test/platformDormant.test.js */
const test = require('node:test');
const assert = require('node:assert');
process.env.PLATFORM_ADMIN_ENABLED = 'false';
const { setup } = require('./helpers/tenants');
let t = null;
test.before(async () => { t = await setup(); });
test.after(async () => { if (t) await t.close(); });

test('platform routes do not exist (same 404 as any unknown path)', async (tc) => {
  if (!t) return tc.skip('no Postgres');
  const a = await fetch(t.base + '/api/platform/restaurants');
  const b = await fetch(t.base + '/api/does-not-exist');
  assert.strictEqual(a.status, 404); assert.strictEqual(b.status, 404);
  assert.strictEqual((await a.text()).replace('/api/platform/restaurants', 'X'), (await b.text()).replace('/api/does-not-exist', 'X'));
});
test('a long secret is just a failed restaurant login, no admin path', async (tc) => {
  if (!t) return tc.skip('no Postgres');
  const { hashPassword } = require('../src/platform/passwords');
  await t.db.query(`INSERT INTO platform_admins (username, password_hash) VALUES ('root', $1)`, [await hashPassword('correct horse battery')]);
  const r = await t.call(null, 'POST', '/api/login', { username: 'root', pin: 'correct horse battery' });
  assert.strictEqual(r.body.ok, false);
  assert.notStrictEqual(r.body.kind, 'platform');
});
