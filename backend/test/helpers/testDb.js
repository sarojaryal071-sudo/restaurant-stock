'use strict';

/**
 * Shared setup for tests that need a real, throwaway Postgres database
 * (auth-cache correctness and the saveStock old-vs-new comparison both
 * exercise real SQL, not pure functions, so a live DB is unavoidable).
 *
 * Call setDatabaseUrl(url) BEFORE requiring any backend module that
 * touches ../database (auth.js, migration.js, inventory.js, ...) - the
 * connection pool is built once from process.env.DATABASE_URL at
 * require time. Each *.test.js file is its own process under
 * `node --test`, so this is safe to do per-file.
 *
 * If the target database can't be reached, callers should skip their
 * tests (via t.skip(...)) rather than fail - this keeps `npm test`
 * green in environments with no Postgres available, while still
 * running for real wherever one is.
 */

function setDatabaseUrl(url) {
  process.env.DATABASE_URL = url;
}

async function canConnect(url) {
  const { Client } = require('pg');
  const client = new Client({ connectionString: url, connectionTimeoutMillis: 2000 });
  try {
    await client.connect();
    await client.end();
    return true;
  } catch (err) {
    return false;
  }
}

module.exports = { setDatabaseUrl, canConnect };
