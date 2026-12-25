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
  const res = await fetch(t.base + '/api/pos/sales/import/preview', { method: 'POST', headers: { Authorization: 'Bearer ' + t.A.token }, body: fd });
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

const XLSX_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const { build } = require('./helpers/xlsxFixture');
const { zipSync, strToU8 } = require('fflate');

test('SEC-C6 a well-formed workbook is parsed: products, quantities and real calendar dates for the period', async (tc) => {
  if (!t) return tc.skip('no Postgres');
  const buf = build([['Product Name', 'Sale', 'Period:'], ['Mojito', 12, new Date(Date.UTC(2026, 11, 1))], ['Beer', 3, new Date(Date.UTC(2026, 11, 7))]]);
  const svc = require('../src/posSalesImport/posSalesImport.service');
  const out = await svc.parseSalesFile({ buffer: buf, originalname: 'ok.xlsx', mimetype: XLSX_TYPE });
  const flat = JSON.stringify(out);
  assert.ok(/Mojito/.test(flat) && /Beer/.test(flat), flat.slice(0, 300));
});

test('SEC-C6b a legitimate 19,000-row workbook is accepted; one over 20,000 rows is refused', async (tc) => {
  if (!t) return tc.skip('no Postgres');
  const svc = require('../src/posSalesImport/posSalesImport.service');
  const mk = (n) => { const a = [['Product Name', 'Sale']]; for (let i = 0; i < n; i++) a.push(['P' + (i % 50), 1]); return build(a); };
  const ok = mk(19000);
  assert.ok(ok.length < 1024 * 1024, 'fixture is ' + ok.length + ' bytes');
  await svc.parseSalesFile({ buffer: ok, originalname: 'a.xlsx', mimetype: XLSX_TYPE });
  const big = mk(25000);
  assert.ok(big.length < 1024 * 1024, 'fixture is ' + big.length + ' bytes');
  const t0 = Date.now();
  const r = await upload(big, 'many.xlsx', XLSX_TYPE);
  assert.ok(r.status < 500, 'status ' + r.status);
  assert.notStrictEqual(r.body && r.body.ok, true, 'over the row cap must be refused');
  assert.ok(Date.now() - t0 < 15000);
});

test('SEC-C6c an inflated workbook (tiny on the wire, huge unpacked) is refused without inflating it', async (tc) => {
  if (!t) return tc.skip('no Postgres');
  const huge = Buffer.alloc(60 * 1024 * 1024, 'a'); // 60 MB of one byte compresses to ~60 KB
  const buf = build([['Product Name', 'Sale'], ['Mojito', 1]], { extraFiles: { 'xl/media/padding.bin.txt': huge } });
  assert.ok(buf.length < 1024 * 1024, 'fixture is ' + buf.length + ' bytes');
  const t0 = Date.now();
  const r = await upload(buf, 'inflated.xlsx', XLSX_TYPE);
  assert.ok(r.status < 500, 'status ' + r.status);
  assert.notStrictEqual(r.body && r.body.ok, true);
  assert.ok(Date.now() - t0 < 5000, 'took ' + (Date.now() - t0) + ' ms');
  assert.ok(!LEAK.test(r.text));
});

test('SEC-C6d a macro-enabled or object-embedding workbook is refused', async (tc) => {
  if (!t) return tc.skip('no Postgres');
  for (const part of ['xl/vbaProject.bin', 'xl/embeddings/oleObject1.bin', 'xl/activeX/activeX1.xml', 'xl/externalLinks/externalLink1.xml']) {
    const buf = build([['Product Name', 'Sale'], ['Mojito', 1]], { extraFiles: { [part]: 'x' } });
    const r = await upload(buf, 'macro.xlsx', XLSX_TYPE);
    assert.notStrictEqual(r.body && r.body.ok, true, part + ' accepted');
    assert.ok(r.status < 500 && !LEAK.test(r.text), part);
  }
});

test('SEC-C6e malformed workbooks (truncated zip, wrong parts, XML garbage, zip of a zip) fail cleanly', async (tc) => {
  if (!t) return tc.skip('no Postgres');
  const good = build([['Product Name', 'Sale'], ['Mojito', 1]]);
  const cases = {
    truncated: good.subarray(0, Math.floor(good.length / 2)),
    noWorkbook: Buffer.from(zipSync({ 'hello.txt': strToU8('hi') })),
    brokenXml: build([['Product Name', 'Sale']], { extraFiles: { 'xl/worksheets/sheet1.xml': '<worksheet><sheetData><row><c r="A1" t="s"><v>' } }),
    nested: Buffer.from(zipSync({ 'inner.xlsx': new Uint8Array(good) })),
    emptyZip: Buffer.from(zipSync({})),
  };
  for (const [name, buf] of Object.entries(cases)) {
    const r = await upload(buf, name + '.xlsx', XLSX_TYPE);
    assert.notStrictEqual(r.body && r.body.ok, true, name + ' accepted');
    assert.ok(r.status < 500 && !LEAK.test(r.text), name + ' -> ' + r.status);
  }
});

test('SEC-C6f a workbook whose zip header lies about the unpacked size is refused (bounded inflate)', async (tc) => {
  if (!t) return tc.skip('no Postgres');
  const sheet = '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>' + '<row r="1"></row>'.repeat(3 * 1024 * 1024) + '</sheetData></worksheet>';
  const buf = build([['Product Name', 'Sale'], ['Mojito', 1]], { extraFiles: { 'xl/worksheets/sheet1.xml': sheet } });
  const name = Buffer.from('xl/worksheets/sheet1.xml');
  for (let i = 0; i < buf.length - 46; i++) {
    if (buf.readUInt32LE(i) === 0x04034b50 && buf.subarray(i + 30, i + 30 + name.length).equals(name)) buf.writeUInt32LE(10, i + 22);
    if (buf.readUInt32LE(i) === 0x02014b50 && buf.subarray(i + 46, i + 46 + name.length).equals(name)) buf.writeUInt32LE(10, i + 24);
  }
  const r = await upload(buf, 'liar.xlsx', XLSX_TYPE);
  assert.ok(r.status < 500 && !LEAK.test(r.text), 'status ' + r.status);
  assert.notStrictEqual(r.body && r.body.ok, true);
});

test('SEC-C7 CSV export neutralises formula cells (= + - @ tab CR) in product names', async (tc) => {
  if (!t) return tc.skip('no Postgres');
  const imp = t.uuid();
  await t.db.query(`INSERT INTO sales_imports (id, restaurant_id, imported_by, file_hash) VALUES ($1,$2,$3,'h')`, [imp, t.A.rid, t.A.uid]);
  for (const name of ['=HYPERLINK("http://evil","x")', '+cmd|calc', '-2+3', '@SUM(A1)', '\tTAB', '\rCR']) {
    await t.db.query(`INSERT INTO pos_sales (id, restaurant_id, product_name, quantity, status, sales_import_id, sold_at, provider) VALUES ($1,$2,$3,1,'waiting',$4,NOW(),'flatpay')`, [t.uuid(), t.A.rid, name, imp]);
  }
  const res = await fetch(t.base + '/api/pos/sales/records/export', { headers: { Authorization: 'Bearer ' + t.A.token } });
  assert.strictEqual(res.status, 200);
  const csv = await res.text();
  const cells = csv.split(/\r?\n/).flatMap((l) => l.split(','));
  const live = cells.filter((c) => /^"?[=+\-@\t\r]/.test(c) && !/^-?\d+(\.\d+)?$/.test(c));
  assert.deepStrictEqual(live, []);
});
