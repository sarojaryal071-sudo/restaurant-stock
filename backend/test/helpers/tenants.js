'use strict';
/**
 * Two-restaurant harness for the cross-tenant tests. Runs the REAL express app on an ephemeral port against a
 * throwaway Postgres SCHEMA (created per run, dropped at the end), so it needs no CREATEDB right and never touches
 * existing data. Point it at a local database with TEST_DATABASE_URL (default: the local throwaway one).
 * Never use a production URL here. The database must already be migrated once (its public schema is the template).
 */
const crypto = require('crypto');
const { canConnect } = require('./testDb');

const BASE_URL = process.env.TEST_DATABASE_URL || 'postgresql://stockrules:stockrules_pw@localhost:5432/stockrules';

async function setup() {
  if (!(await canConnect(BASE_URL))) return null;
  const schema = 't_' + crypto.randomBytes(5).toString('hex');
  const { Client } = require('pg');
  const admin = new Client({ connectionString: BASE_URL });
  await admin.connect();
  await admin.query(`CREATE SCHEMA ${schema}`);
  // The migration is not safe on a completely empty database (it ALTERs some tables before it creates them), so the
  // throwaway schema starts as an empty copy of the table structure of the local, already-migrated `public` schema.
  const tabs = await admin.query(`SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE'`);
  for (const r of tabs.rows) {
    await admin.query(`CREATE TABLE ${schema}."${r.table_name}" (LIKE public."${r.table_name}" INCLUDING DEFAULTS INCLUDING INDEXES INCLUDING CONSTRAINTS)`);
  }
  const sep = BASE_URL.includes('?') ? '&' : '?';
  process.env.DATABASE_URL = `${BASE_URL}${sep}options=-c%20search_path%3D${schema}`;
  process.env.PLATFORM_ADMIN_ENABLED = process.env.PLATFORM_ADMIN_ENABLED || 'true';

  const { v4: uuid } = require('uuid');
  const { runMigrations } = require('../../migration');
  const db = require('../../database');
  await runMigrations();               // empty schema: creates everything
  // Restaurants + managers first, then migrate again so the migration seeds their roles / role_ids.
  const mk = async (name, code) => {
    const rid = uuid();
    await db.query(`INSERT INTO restaurants (id, name, restaurant_code) VALUES ($1, $2, $3)`, [rid, name, code]);
    const uid = uuid();
    await db.query(`INSERT INTO users (id, name, username, role, restaurant_id, password_hash, is_active) VALUES ($1,$2,$3,'manager',$4,$5,TRUE)`,
      [uid, name + ' Owner', 'owner@' + code, rid, crypto.createHash('sha256').update('1234').digest('hex')]);
    return { rid, uid, code };
  };
  const A = await mk('Alpha', 'alpha');
  const B = await mk('Bravo', 'bravo');
  await runMigrations();
  await db.query(`UPDATE settings SET value = 'true' WHERE key = 'requireAuth'`);

  const auth = require('../../auth');
  auth.clearAllAuthCaches();
  A.token = await auth.createSession(A.uid, A.rid);
  B.token = await auth.createSession(B.uid, B.rid);

  const { app } = require('../../server');
  const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  const base = `http://127.0.0.1:${server.address().port}`;

  // Calls the API like the frontend does (token in the Authorization header only).
  async function call(token, method, path, body) {
    require('../../src/rateStore').reset();   // the fuzz/route-sweep suites make thousands of calls from one IP; rate limiting has its own tests (raw fetch)
    const url = new URL(base + path);
    const opts = { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) } };
    if (method !== 'GET') opts.body = JSON.stringify(body || {});
    const res = await fetch(url, opts);
    let json = null; try { json = await res.json(); } catch (e) { /* not json */ }
    return { status: res.status, body: json, ok: !!(res.status < 400 && json && json.ok === true) };
  }
  async function close() {
    try { require('../../src/support/hub').close(); } catch (e) { /* ignore */ }
    server.close();
    try { await db.pool.end(); } catch (e) { /* ignore */ }
    await admin.query(`DROP SCHEMA ${schema} CASCADE`).catch(() => {});
    await admin.end();
  }
  return { A, B, db, call, close, base, auth, uuid, server };
}

module.exports = { setup };
