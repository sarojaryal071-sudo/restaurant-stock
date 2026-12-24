'use strict';
/** requireAuth fails closed in production.   node --test test/requireAuthFailClosed.test.js */
const test = require('node:test');
const assert = require('node:assert');
const { setup } = require('./helpers/tenants');
let t = null;
test.before(async () => { t = await setup(); });
test.after(async () => { delete process.env.NODE_ENV; if (t) await t.close(); });

test('setting "false" or missing + NODE_ENV=production still needs a valid token', async (tc) => {
  if (!t) return tc.skip('no Postgres');
  const auth = require('../auth');
  for (const mode of ['false', 'missing']) {
    if (mode === 'false') await t.db.query(`UPDATE settings SET value = 'false' WHERE key = 'requireAuth'`);
    else await t.db.query(`DELETE FROM settings WHERE key = 'requireAuth'`);
    auth.clearAllAuthCaches();
    process.env.NODE_ENV = 'production';
    const noTok = await t.call(null, 'GET', '/api/?action=loadStock');
    assert.strictEqual(noTok.status, 401, mode + ': no token must be refused');
    assert.strictEqual((await t.call(t.A.token, 'GET', '/api/?action=loadStock')).ok, true, mode + ': a valid token works');
    // development / tests keep the legacy behaviour
    delete process.env.NODE_ENV; auth.clearAllAuthCaches();
    assert.notStrictEqual((await t.call(null, 'GET', '/api/?action=loadStock')).status, 401, mode + ': dev keeps legacy mode');
  }
  await t.db.query(`INSERT INTO settings (key, value) VALUES ('requireAuth','true') ON CONFLICT (key) DO UPDATE SET value='true'`);
  auth.clearAllAuthCaches();
});
