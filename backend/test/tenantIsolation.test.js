'use strict';
/**
 * Cross-tenant isolation: restaurant A's manager tries to read / change / delete / reference restaurant B's data
 * through every route that takes an id (or a referenced id) from the client. Each attack must fail AND leave B's data
 * untouched. Runs the real app against a throwaway schema (see helpers/tenants.js). Skips when no Postgres is reachable.
 *   node --test test/tenantIsolation.test.js
 */
const test = require('node:test');
const assert = require('node:assert');
const { setup } = require('./helpers/tenants');

let t = null;
const B = {};          // ids of restaurant B's resources
const A = {};          // ids of restaurant A's own resources (for "reference B from A" attacks)
const failures = [];

test.before(async () => {
  t = await setup();
  if (!t) return;
  const { db, call, uuid } = t;
  const tok = (x) => x.token;

  // ---- seed both tenants with the same kinds of data (through the real API where it is simple)
  for (const [name, side] of [['b', B], ['a', A]]) {
    const R = name === 'b' ? t.B : t.A;
    side.cat = uuid();
    await db.query(`INSERT INTO categories (id, restaurant_id, name) VALUES ($1,$2,$3)`, [side.cat, R.rid, 'Cat ' + name]);
    side.item = uuid();
    await db.query(`INSERT INTO items (id, restaurant_id, category_id, name, unit) VALUES ($1,$2,$3,$4,'bottle')`, [side.item, R.rid, side.cat, 'Item ' + name]);
    await db.query(`INSERT INTO stocks (id, item_id, restaurant_id, quantity) VALUES ($1,$2,$3,10)`, [uuid(), side.item, R.rid]);
    let r = await call(tok(R), 'POST', '/api/recipe-categories-unused', {}); // placeholder (no-op route)
    r = await call(tok(R), 'POST', '/api', { action: 'createRecipeCategory', name: 'RC ' + name });
    side.recipeCat = r.body && (r.body.category && r.body.category.id || r.body.id);
    r = await call(tok(R), 'POST', '/api', { action: 'createRecipe', name: 'Recipe ' + name, ingredients: [{ inventoryItemId: side.item, amount: 4, unit: 'cl' }] });
    side.recipe = r.body && r.body.recipe && r.body.recipe.id;
    r = await call(tok(R), 'POST', '/api/tax-rates', { name: 'Tax ' + name, percent: 14 });
    side.tax = r.body && r.body.rate && r.body.rate.id;
    r = await call(tok(R), 'POST', '/api/roles', { name: 'Role ' + name });
    side.role = r.body && (r.body.role && r.body.role.id || r.body.id);
    r = await call(tok(R), 'POST', '/api/staff', { name: 'Staff ' + name, pin: '4321', roleId: side.role });
    side.staff = r.body && r.body.user && r.body.user.id;
    r = await call(tok(R), 'POST', '/api/serving-units', { name: 'Unit ' + name });
    side.unit = r.body && (r.body.unit && r.body.unit.id || r.body.id);
    r = await call(tok(R), 'POST', '/api/packages', { itemId: side.item, packageUnit: 'case', unitsPerPackage: 6 });
    side.pkg = r.body && (r.body.package && r.body.package.id || r.body.id);
    side.import = uuid();
    await db.query(`INSERT INTO sales_imports (id, restaurant_id, imported_by, file_hash) VALUES ($1,$2,$3,$4)`, [side.import, R.rid, R.uid, 'h' + name]);
    side.sale = uuid();
    await db.query(`INSERT INTO pos_sales (id, restaurant_id, product_name, quantity, status, sales_import_id, sold_at, provider)
                    VALUES ($1,$2,$3,2,'waiting',$4,NOW(),'flatpay')`, [side.sale, R.rid, 'Secret Product ' + name, side.import]);
    side.alloc = uuid();
    await db.query(`INSERT INTO pending_allocations (id, restaurant_id) VALUES ($1,$2)`, [side.alloc, R.rid]).catch(() => {});
  }
  // stock adjustment + stock intake through the API
  let r = await call(t.B.token, 'GET', '/api/config');
  const reason = (r.body.inventory.adjustmentReasons.increase[0] || {}).value;
  r = await call(t.B.token, 'POST', '/api', { action: 'saveStock', updates: [{ itemId: B.item, quantity: 12, reason }] });
  B.adj = (await db.query(`SELECT id FROM inventory_adjustments WHERE restaurant_id = $1 ORDER BY created_at DESC LIMIT 1`, [t.B.rid])).rows[0];
  B.adj = B.adj && B.adj.id;
  B.reason = reason;
  r = await call(t.B.token, 'POST', '/api/stock-intake', { purchaseDate: '2026-12-01', items: [{ itemId: B.item, quantityPurchased: 2 }] });
  B.intake = (await db.query(`SELECT id FROM stock_intakes WHERE restaurant_id = $1 LIMIT 1`, [t.B.rid])).rows[0];
  B.intake = B.intake && B.intake.id;
});

test.after(async () => { if (t) await t.close(); });

// One attack: a request as A against B's ids. It must not succeed.
async function attack(label, method, path, body, opts) {
  const r = await t.call(t.A.token, method, path, body);
  if (r.ok && !(opts && opts.dataOnly)) failures.push(`${label}: request SUCCEEDED (${method} ${path})`);
  return r;
}
async function intact(label, sql, params, expected) {
  const r = await t.db.query(sql, params);
  const got = JSON.stringify(r.rows);
  if (got !== JSON.stringify(expected)) failures.push(`${label}: B data changed -> ${got}`);
}

test('seed data exists for both restaurants', (tc) => {
  if (!t) return tc.skip('no Postgres');
  for (const k of ['item', 'recipe', 'role', 'staff', 'tax', 'unit', 'pkg', 'sale']) {
    assert.ok(B[k], 'B.' + k + ' was not created'); assert.ok(A[k], 'A.' + k + ' was not created');
  }
});

test('A cannot touch B: items, categories, stock', async (tc) => {
  if (!t) return tc.skip('no Postgres');
  await attack('updateItem', 'POST', '/api', { action: 'updateItem', itemId: B.item, name: 'HACKED' });
  await attack('deleteItem', 'POST', '/api', { action: 'deleteItem', itemId: B.item });
  await attack('restoreItem', 'POST', '/api', { action: 'restoreItem', itemId: B.item });
  await attack('updateCategory', 'POST', '/api', { action: 'updateCategory', categoryId: B.cat, name: 'HACKED' });
  await attack('deleteCategory', 'POST', '/api', { action: 'deleteCategory', categoryId: B.cat });
  await attack('restoreCategory', 'POST', '/api', { action: 'restoreCategory', categoryId: B.cat });
  const q0 = (await t.db.query(`SELECT quantity::float AS q FROM stocks WHERE item_id = $1`, [B.item])).rows;
  await attack('saveStock', 'POST', '/api', { action: 'saveStock', updates: [{ itemId: B.item, quantity: 999, reason: B.reason }] }, { dataOnly: true });
  await intact('items', `SELECT name, is_deleted FROM items WHERE id = $1`, [B.item], [{ name: 'Item b', is_deleted: false }]);
  await intact('categories', `SELECT name, is_deleted FROM categories WHERE id = $1`, [B.cat], [{ name: 'Cat b', is_deleted: false }]);
  await intact('stock', `SELECT quantity::float AS q FROM stocks WHERE item_id = $1`, [B.item], q0);
  assert.deepStrictEqual(failures.splice(0), []);
});

test('A cannot reference B ids from A\'s own records', async (tc) => {
  if (!t) return tc.skip('no Postgres');
  await attack('updateItem(categoryId of B)', 'POST', '/api', { action: 'updateItem', itemId: A.item, categoryId: B.cat });
  await attack('addCustomItem(categoryId of B)', 'POST', '/api', { action: 'addCustomItem', categoryId: B.cat, name: 'Planted', unit: 'bottle', quantity: 1 });
  await attack('updateCategory(taxRateId of B)', 'POST', '/api', { action: 'updateCategory', categoryId: A.cat, taxRateId: B.tax });
  await attack('createRecipe(item of B)', 'POST', '/api', { action: 'createRecipe', name: 'X', ingredients: [{ inventoryItemId: B.item, amount: 1, unit: 'cl' }] });
  await attack('createRecipe(category of B)', 'POST', '/api', { action: 'createRecipe', name: 'X2', categoryId: B.recipeCat, ingredients: [] });
  await attack('updateRecipe(item of B)', 'POST', '/api', { action: 'updateRecipe', recipeId: A.recipe, ingredients: [{ inventoryItemId: B.item, amount: 1, unit: 'cl' }] });
  await attack('createStaff(role of B)', 'POST', '/api/staff', { name: 'Intruder', pin: '1111', roleId: B.role });
  await attack('updateStaff(role of B)', 'PATCH', '/api/staff/' + A.staff, { roleId: B.role });
  await attack('createRole(copy of B)', 'POST', '/api/roles', { name: 'Copycat', copyFromRoleId: B.role });
  await attack('createPackage(item of B)', 'POST', '/api/packages', { itemId: B.item, packageUnit: 'crate', unitsPerPackage: 3 });
  await attack('intake(item of B)', 'POST', '/api/stock-intake', { purchaseDate: '2026-12-02', items: [{ itemId: B.item, quantityPurchased: 1 }] });
  await attack('mapping(item of B)', 'POST', '/api/pos/sales/mappings', { sourceProductName: 'Planted name', itemId: B.item });
  await attack('mapping(recipe of B)', 'POST', '/api/pos/sales/mappings', { sourceProductName: 'Planted name 2', recipeId: B.recipe });
  await attack('confirm-names(item of B)', 'POST', '/api/pos/sales/import/confirm-names', { confirmations: [{ name: 'Planted 3', itemId: B.item }] }, { dataOnly: true });
  await attack('confirm-names(recipe of B)', 'POST', '/api/pos/sales/import/confirm-names', { confirmations: [{ name: 'Planted 4', recipeId: B.recipe }] }, { dataOnly: true });
  await attack('recordSale(recipe of B)', 'POST', '/api', { action: 'recordSale', recipeId: B.recipe, quantity: 1 });
  const mapped = await t.db.query(`SELECT 1 FROM sales_product_mappings WHERE restaurant_id = $1 AND (item_id = $2 OR recipe_id = $3)`, [t.A.rid, B.item, B.recipe]);
  if (mapped.rows.length) failures.push('A has a sales mapping that points at B\'s item/recipe');
  const own = await t.db.query(`SELECT category_id FROM items WHERE id = $1`, [A.item]);
  if (own.rows[0].category_id !== A.cat) failures.push('A item was moved into B category');
  assert.deepStrictEqual(failures.splice(0), []);
});

test('A cannot touch B: recipes, roles, staff, tax, packages, units', async (tc) => {
  if (!t) return tc.skip('no Postgres');
  await attack('getRecipe', 'GET', '/api?action=getRecipe&recipeId=' + B.recipe);
  await attack('updateRecipe', 'POST', '/api', { action: 'updateRecipe', recipeId: B.recipe, name: 'HACKED' });
  await attack('deleteRecipe', 'POST', '/api', { action: 'deleteRecipe', recipeId: B.recipe });
  await attack('getRecipeCost', 'GET', '/api?action=getRecipeCost&recipeId=' + B.recipe);
  await attack('saveRecipeCosting', 'POST', '/api', { action: 'saveRecipeCosting', recipeId: B.recipe, sellingPrice: 1 });
  await attack('setIngredientCost', 'POST', '/api', { action: 'setIngredientCost', recipeId: B.recipe, inventoryItemId: B.item, cost: 1 });
  await attack('renameRecipeCategory', 'POST', '/api', { action: 'renameRecipeCategory', categoryId: B.recipeCat, name: 'HACKED' });
  await attack('deleteRecipeCategory', 'POST', '/api', { action: 'deleteRecipeCategory', categoryId: B.recipeCat });
  await attack('rename role', 'PATCH', '/api/roles/' + B.role, { name: 'HACKED' });
  await attack('delete role', 'DELETE', '/api/roles/' + B.role);
  await attack('get role perms', 'GET', '/api/roles/' + B.role + '/permissions');
  await attack('put role perms', 'PUT', '/api/roles/' + B.role + '/permissions', { permissions: { settings: { manage: true } } });
  await attack('patch staff', 'PATCH', '/api/staff/' + B.staff, { name: 'HACKED' });
  await attack('delete staff', 'DELETE', '/api/staff/' + B.staff);
  await attack('staff history', 'GET', '/api/staff/' + B.staff + '/history');
  await attack('patch tax', 'PATCH', '/api/tax-rates/' + B.tax, { name: 'HACKED', percent: 99 });
  await attack('delete tax', 'DELETE', '/api/tax-rates/' + B.tax);
  await attack('patch package', 'PATCH', '/api/packages/' + B.pkg, { unitsPerPackage: 99 });
  await attack('delete package', 'DELETE', '/api/packages/' + B.pkg);
  await attack('put serving unit', 'PUT', '/api/serving-units/' + B.unit, { name: 'HACKED' });
  await attack('delete serving unit', 'DELETE', '/api/serving-units/' + B.unit);
  await intact('recipe', `SELECT name, is_active FROM recipes WHERE id = $1`, [B.recipe], [{ name: 'Recipe b', is_active: true }]);
  await intact('role', `SELECT name FROM roles WHERE id = $1`, [B.role], [{ name: 'Role b' }]);
  await intact('staff', `SELECT name, is_active, is_deleted FROM users WHERE id = $1`, [B.staff], [{ name: 'Staff b', is_active: true, is_deleted: false }]);
  await intact('tax', `SELECT name, percent::float AS p FROM tax_rates WHERE id = $1`, [B.tax], [{ name: 'Tax b', p: 14 }]);
  await intact('package', `SELECT units_per_package::float AS u FROM item_packages WHERE id = $1`, [B.pkg], [{ u: 6 }]);
  await intact('unit', `SELECT name FROM serving_units WHERE id = $1`, [B.unit], [{ name: 'Unit b' }]);
  assert.deepStrictEqual(failures.splice(0), []);
});

test('A cannot touch B: sales, imports, adjustments, intakes, allocations', async (tc) => {
  if (!t) return tc.skip('no Postgres');
  await attack('reverse adjustment', 'POST', '/api/inventory/adjustments/' + B.adj + '/reverse', { note: 'x' });
  await attack('cancel intake', 'POST', '/api/stock-intake/' + B.intake + '/cancel', {});
  await attack('patch intake', 'PATCH', '/api/stock-intake/' + B.intake, { purchaseDate: '2026-01-01', items: [] });
  await attack('cancel import', 'POST', '/api/pos/sales/import/' + B.import + '/cancel', {});
  await attack('import period', 'POST', '/api/pos/sales/import/' + B.import + '/period', { from: '2026-01-01', to: '2026-01-02' });
  await attack('waiting apply (B line)', 'POST', '/api/pos/sales/waiting/apply', { decisions: [{ id: B.sale, action: 'skip' }] });
  await attack('alloc details', 'GET', '/api?action=getPendingAllocationDetails&allocationId=' + B.alloc);
  await attack('alloc resolve', 'POST', '/api', { action: 'resolvePendingAllocation', allocationId: B.alloc, mappings: [] });
  await intact('adjustment', `SELECT reversed_at IS NULL AS open FROM inventory_adjustments WHERE id = $1`, [B.adj], [{ open: true }]);
  await intact('sale line', `SELECT status FROM pos_sales WHERE id = $1`, [B.sale], [{ status: 'waiting' }]);
  // reads: nothing of B may come back through A's lists / filters
  const leaks = [];
  const scan = async (label, path) => {
    const r = await t.call(t.A.token, 'GET', path);
    const s = JSON.stringify(r.body || {});
    if (s.includes('Secret Product b') || s.includes(B.sale) || s.includes('Item b') || s.includes('Recipe b') || s.includes(B.item)) leaks.push(label);
  };
  await scan('records importId', '/api/pos/sales/records?period=all&importId=' + B.import);
  await scan('records import-lines', '/api/pos/sales/records/import-lines?importId=' + B.import);
  await scan('records group-lines', '/api/pos/sales/records/group-lines?period=all&groupType=item&groupId=' + B.item);
  await scan('records staffId', '/api/pos/sales/records?period=all&staffId=' + t.B.uid);
  await scan('records unmapped', '/api/pos/sales/records/unmapped?period=all');
  await scan('waiting list', '/api/pos/sales/waiting');
  await scan('import history', '/api/pos/sales/import/history?period=all');
  await scan('loadStock', '/api?action=loadStock');
  await scan('listRecipes', '/api?action=listRecipes');
  await scan('adjustments list', '/api/inventory/adjustments?period=all');
  await scan('audit logs', '/api/audit/logs?period=all');
  await scan('staff list', '/api/staff');
  await scan('reports sales', '/api/reports/sales?dateFrom=2000-01-01&dateTo=2100-01-01');
  await scan('reports waiting', '/api/reports/waiting?dateFrom=2000-01-01&dateTo=2100-01-01');
  if (leaks.length) failures.push('reads leaked B data: ' + leaks.join(', '));
  assert.deepStrictEqual(failures.splice(0), []);
});

test('unauthenticated and foreign tokens get nothing', async (tc) => {
  if (!t) return tc.skip('no Postgres');
  const noTok = await t.call(null, 'GET', '/api?action=loadStock');
  assert.strictEqual(noTok.status, 401);
  const bogus = await t.call('00000000-0000-0000-0000-000000000000', 'GET', '/api?action=loadStock');
  assert.strictEqual(bogus.status, 401);
});
