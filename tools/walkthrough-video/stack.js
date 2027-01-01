#!/usr/bin/env node
'use strict';
/**
 * The throwaway local stack: an isolated Postgres cluster (own data folder, own port, loopback only), the demo data, two
 * template databases, and on demand one backend per recording, each on its own copy of a template.
 *   node stack.js up | down
 * No environment DATABASE_URL is ever read: the address below is the only database this pipeline can talk to.
 */
const fs = require('fs'), path = require('path'), http = require('http'), { spawn, spawnSync } = require('child_process');
const ROOT = path.resolve(__dirname, '../..'), PG = '/var/tmp/walkthrough-pg', PORT = 55432, HOST = '127.0.0.1';
const url = (db) => `postgresql://demo@${HOST}:${PORT}/${db}`;
const bin = (() => { const d = '/usr/lib/postgresql'; const v = fs.existsSync(d) ? fs.readdirSync(d).sort((a, b) => b - a)[0] : null; return v ? `${d}/${v}/bin/` : ''; })();
const run = (cmd, args, opt = {}) => { const r = spawnSync(cmd, args, { encoding: 'utf8', ...opt }); if (r.status !== 0) throw new Error(`${cmd} ${args.join(' ')}\n${r.stdout}\n${r.stderr}`); return r.stdout; };
// Postgres refuses to run as root; then it runs as the "postgres" system user.
const pg = (line) => (process.getuid() === 0 ? run('su', ['postgres', '-c', line], { stdio: ['ignore', 'ignore', 'pipe'] }) : run('sh', ['-c', line], { stdio: ['ignore', 'ignore', 'pipe'] }));
const sql = (...q) => run('psql', ['-q', '-v', 'ON_ERROR_STOP=1', url('postgres'), ...q.flatMap((x) => ['-c', x])]);
const env = (db, extra) => { const e = { PATH: process.env.PATH, HOME: process.env.HOME, DATABASE_URL: url(db), NODE_ENV: 'development', ...extra }; if (process.env.DEMO_TODAY) e.DEMO_TODAY = process.env.DEMO_TODAY; return e; };

function up() {
  if (!fs.existsSync(path.join(ROOT, 'backend/node_modules'))) run('npm', ['ci', '--prefix', path.join(ROOT, 'backend')]);
  if (!fs.existsSync(PG + '/data')) {
    fs.mkdirSync(PG, { recursive: true }); if (process.getuid() === 0) run('chown', ['postgres', PG]);
    pg(`${bin}initdb -D ${PG}/data -U demo --auth=trust -E UTF8`);
  }
  if (spawnSync(bin + 'pg_isready', ['-h', HOST, '-p', String(PORT)]).status !== 0) pg(`${bin}pg_ctl -D ${PG}/data -o "-p ${PORT} -k ${PG} -c listen_addresses=${HOST} -c fsync=off" -l ${PG}/log -w start`);
  for (const d of ['film_seed', 'film_a', 'film_b']) sql(`DROP DATABASE IF EXISTS ${d} WITH (FORCE)`);
  sql('CREATE DATABASE film_seed');
  const node = (...a) => run('node', a, { cwd: __dirname, env: env('film_seed') });
  node('seed.js'); node('prepare.js', 'month'); sql('CREATE DATABASE film_a TEMPLATE film_seed');
  process.stdout.write(node('prepare.js', 'today').split('\n').filter((l) => /prepared/.test(l)).join('\n') + '\n'); sql('CREATE DATABASE film_b TEMPLATE film_seed');
}
function down() { try { pg(`${bin}pg_ctl -D ${PG}/data -m immediate stop`); } catch (e) { /* not running */ } fs.rmSync(PG, { recursive: true, force: true }); }

// One backend on a fresh copy of a template. Resolves to { api, db, stop }.
const freePort = () => new Promise((r) => { const s = http.createServer().listen(0, HOST, () => { const p = s.address().port; s.close(() => r(p)); }); });
const children = new Set();
for (const sig of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.on(sig, () => process.exit(1));
process.on('exit', () => children.forEach((c) => c.kill()));   // never leave a backend behind
async function backend(name, template, origin) {
  const port = await freePort();
  const db = 'clip_' + name.replace(/\W/g, '_');
  sql(`DROP DATABASE IF EXISTS ${db} WITH (FORCE)`, `CREATE DATABASE ${db} TEMPLATE ${template}`);
  const p = spawn('node', ['server.js'], { cwd: path.join(ROOT, 'backend'), env: env(db, { PORT: String(port), FRONTEND_URL: origin }), stdio: 'ignore' }); children.add(p);
  for (let i = 0; ; i++) { try { await fetch(`http://${HOST}:${port}/api/ping`); break; } catch (e) { if (i > 100) throw new Error('backend did not start'); await new Promise((r) => setTimeout(r, 100)); } }
  return { api: `http://localhost:${port}/api`, db: url(db), stop: () => { p.kill(); children.delete(p); } };
}
// The app's own static files.
const TYPES = { html: 'text/html', js: 'text/javascript', css: 'text/css', json: 'application/json', woff2: 'font/woff2', png: 'image/png', svg: 'image/svg+xml', ico: 'image/x-icon', webp: 'image/webp', jpg: 'image/jpeg' };
function frontend() {
  const base = path.join(ROOT, 'frontend');
  const s = http.createServer((q, r) => { const f = path.normalize(path.join(base, decodeURIComponent(q.url.split('?')[0]))); if (!f.startsWith(base) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { r.writeHead(404); return r.end(); } r.writeHead(200, { 'Content-Type': TYPES[f.split('.').pop()] || 'application/octet-stream' }); fs.createReadStream(f).pipe(r); });
  return new Promise((res) => s.listen(0, HOST, () => res({ origin: `http://localhost:${s.address().port}`, stop: () => s.close() })));
}
module.exports = { up, down, backend, frontend };
if (require.main === module) { const c = process.argv[2]; if (c === 'up') up(); else if (c === 'down') down(); else { console.error('usage: node stack.js up|down'); process.exit(1); } }
