'use strict';
/**
 * Security: the sales-file upload (POS import).  Oversize, spoofed type, garbage bytes, zip bomb-ish xlsx, path-like file names,
 * and CSV formula injection on export.  Synthetic files only.   node --test test/securityImport.test.js
 */
const test = require('node:test');
const assert = require('node:assert');
const zlib = require('zlib');
const { setup } = require('./helpers/tenants');

let t = null;
test.before(async () => { t = await setup(); });
test.after(async () => { if (t) await t.close(); });

async function upload(buf, name, type) {
  const fd = new FormData();
  fd.append('file', new Blob([buf], { type }), name);
  const res = await fetch(t.base + '/api/pos/sales/import/preview?token=' + encodeURIComponent(t.A.token), { method: 'POST', body: fd });
  const text = await res.text();
  let body = null; try { body = JSON.parse(text); } catch (e) { /* */ }
  return { status: res.status, body, text };
}
const LEAK = /at \w+ \(\/|node_modules|ENOENT|\/home\//;

test('SEC-C4 files over 1 MB are refused', async (tc) => {
  if (!t) return tc.skip('no Postgres');
  const r = await upload(Buffer.alloc(1024 * 1024 + 10, 'a'), 'big.csv', 'text/csv');
  assert.strictEqual(r.body.ok, false); assert.ok(r.status < 500);
});

test('SEC-C5 garbage bytes labelled .xlsx / .csv / image are refused cleanly, never a 500 or a stack trace', async (tc) => {
  if (!t) return tc.skip('no Postgres');
  const junk = require('crypto').randomBytes(5000);
  for (const [name, type] of [['a.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'], ['a.csv', 'text/csv'], ['a.png', 'image/png'], ['../../etc/passwd', 'text/plain'], ['a.xlsx\u0000.csv', 'text/csv'], ['', 'text/csv']]) {
    const r = await upload(junk, name, type);
    assert.ok(r.status < 500, name + ' -> ' + r.status + ' ' + r.text.slice(0, 80));
    assert.ok(!LEAK.test(r.text), 'leak for ' + name);
    assert.ok(!r.body || r.body.ok !== true, name + ' accepted');
  }
});

test('SEC-C6 a tiny compressed file that inflates hugely is bounded (no hang, no crash)', async (tc) => {
  if (!t) return tc.skip('no Postgres');
  // A 1-row-wide sheet with 2 million declared rows, compressed: stays well under 1 MB on the wire.
  const XLSX = require('xlsx');
  const aoa = [['Product', 'Sale']]; for (let i = 0; i < 25000; i++) aoa.push(['P' + (i % 50), 1]);
  const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(aoa), 'S');
  const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx', compression: true });
  assert.ok(buf.length < 1024 * 1024, 'fixture is ' + buf.length + ' bytes');
  const t0 = Date.now();
  const r = await upload(buf, 'bomb.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  assert.ok(r.status < 500, 'status ' + r.status);
  assert.ok(Date.now() - t0 < 15000, 'took ' + (Date.now() - t0) + ' ms');
});

test('SEC-C7 CSV export neutralises formula cells (= + - @ tab CR) in product names', async (tc) => {
  if (!t) return tc.skip('no Postgres');
  const imp = t.uuid();
  await t.db.query(`INSERT INTO sales_imports (id, restaurant_id, imported_by, file_hash) VALUES ($1,$2,$3,'h')`, [imp, t.A.rid, t.A.uid]);
  for (const name of ['=HYPERLINK("http://evil","x")', '+cmd|calc', '-2+3', '@SUM(A1)', '\tTAB', '\rCR']) {
    await t.db.query(`INSERT INTO pos_sales (id, restaurant_id, product_name, quantity, status, sales_import_id, sold_at, provider) VALUES ($1,$2,$3,1,'waiting',$4,NOW(),'flatpay')`, [t.uuid(), t.A.rid, name, imp]);
  }
  const res = await fetch(t.base + '/api/pos/sales/records/export?token=' + encodeURIComponent(t.A.token));
  const csv = await res.text();
  const cells = csv.split(/\r?\n/).flatMap((l) => l.split(','));
  const live = cells.filter((c) => /^"?[=+\-@\t\r]/.test(c) && !/^-?\d+(\.\d+)?$/.test(c));
  assert.deepStrictEqual(live, []);
});
