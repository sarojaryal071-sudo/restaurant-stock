'use strict';
/** A restaurant PIN can never be long enough to reach the admin login path.   node --test test/pinCap.test.js */
const test = require('node:test');
const assert = require('node:assert');
const { setup } = require('./helpers/tenants');
let t = null, adminTok = null;
test.before(async () => {
  process.env.PLATFORM_ADMIN_ENABLED = 'true';
  t = await setup(); if (!t) return;
  const { hashPassword } = require('../src/platform/passwords');
  await t.db.query(`INSERT INTO platform_admins (username, password_hash) VALUES ('root', $1)`, [await hashPassword('correct horse battery')]);
  adminTok = (await t.call(null, 'POST', '/api/login', { username: 'root', pin: 'correct horse battery' })).body.token;
});
test.after(async () => { if (t) await t.close(); });

const BAD = ['123', '1234567', '123456789012', 'correct horse battery', '12 34', '12a45', '', null, ['1234'], { a: 1 }];
test('staff creation and edit refuse anything but 4-6 digits', async (tc) => {
  if (!t) return tc.skip('no Postgres');
  const role = (await t.call(t.A.token, 'POST', '/api/roles', { name: 'Floor' })).body.role.id;
  for (const pin of BAD) {
    const r = await t.call(t.A.token, 'POST', '/api/staff', { name: 'Bad Pin', pin, roleId: role });
    assert.strictEqual(r.body.ok, false, 'create accepted ' + JSON.stringify(pin));
  }
  const ok = await t.call(t.A.token, 'POST', '/api/staff', { name: 'Good Pin', pin: '123456', roleId: role });
  assert.strictEqual(ok.body.ok, true);
  for (const pin of BAD.filter(x => x !== '' && x !== null)) {
    const r = await t.call(t.A.token, 'PATCH', '/api/staff/' + ok.body.user.id, { pin });
    assert.strictEqual(r.body.ok, false, 'edit accepted ' + JSON.stringify(pin));
  }
  const login = await t.call(null, 'POST', '/api/login', { username: ok.body.user.username, pin: '123456' });
  assert.strictEqual(login.body.ok, true);
});

test('platform-created and reset owner PINs are exactly 6 digits', async (tc) => {
  if (!t) return tc.skip('no Postgres');
  for (let i = 0; i < 20; i++) {
    const c = await t.call(adminTok, 'POST', '/api/platform/restaurants', { name: 'Pin Place ' + i, ownerName: 'Own ' + i });
    assert.match(c.body.restaurant.temporaryPin, /^\d{6}$/);
    if (i < 3) assert.match((await t.call(adminTok, 'POST', `/api/platform/restaurants/${c.body.restaurant.id}/reset-owner-pin`, {})).body.temporaryPin, /^\d{6}$/);
  }
});
