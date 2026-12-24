#!/usr/bin/env node
'use strict';
/**
 * Creates (or resets the password of) a platform admin.
 *   PLATFORM_ADMIN_PASSWORD='...' node scripts/create-platform-admin.js <username>
 *   node scripts/create-platform-admin.js <username>        (asks for the password, hidden)
 * There is no default password. Remove PLATFORM_ADMIN_PASSWORD from the environment afterwards.
 */
require('dotenv').config();
const readline = require('readline');
const { hashPassword, MIN_LENGTH } = require('../src/platform/passwords');

function askHidden(prompt) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    rl._writeToOutput = function (s) { if (s.includes(prompt)) rl.output.write(s); };
    rl.question(prompt, (a) => { rl.close(); process.stdout.write('\n'); resolve(a); });
  });
}

async function main() {
  const username = String(process.argv[2] || '').trim();
  if (!/^[a-zA-Z0-9._-]{3,40}$/.test(username)) { console.error('Usage: node scripts/create-platform-admin.js <username>  (3-40 letters, digits . _ -)'); process.exit(1); }
  const password = process.env.PLATFORM_ADMIN_PASSWORD || await askHidden('Password (min ' + MIN_LENGTH + ' characters): ');
  if (String(password).length < MIN_LENGTH) { console.error('The password must be at least ' + MIN_LENGTH + ' characters.'); process.exit(1); }
  const { query, pool } = require('../database');
  const { runMigrations } = require('../migration');
  await runMigrations();
  const hash = await hashPassword(password);
  const r = await query(
    `INSERT INTO platform_admins (username, password_hash) VALUES ($1, $2)
     ON CONFLICT (lower(username)) DO UPDATE SET password_hash = $2, disabled = FALSE, failed_logins = 0, locked_until = NULL
     RETURNING (xmax = 0) AS created`, [username, hash]);
  await query(`INSERT INTO platform_audit_log (admin_username, action, details) VALUES ($1, $2, '{"via":"cli"}'::jsonb)`,
    [username, r.rows[0].created ? 'ADMIN_CREATED' : 'ADMIN_PASSWORD_RESET']);
  console.log(r.rows[0].created ? 'Platform admin created: ' + username : 'Platform admin password reset: ' + username);
  if (process.env.PLATFORM_ADMIN_PASSWORD) console.log('Remember to remove PLATFORM_ADMIN_PASSWORD from the environment now.');
  await pool.end();
}
main().catch((e) => { console.error('Failed:', e.message); process.exit(1); });
