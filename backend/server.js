require('dotenv').config();
const express = require('express');
const cors = require('cors');
const compression = require('compression');
const { runMigrations } = require('./migration');
const { pool } = require('./database');
const { tokenOf, login, logout, changePin, requireAuth, validateSession, sessionIdleMinutes, touchSession, getRestaurant, resolvePermissions } = require('./auth');
const requirePermission = require('./src/middleware/requirePermission');
const inventory = require('./inventory');
const recipes = require('./recipes');
const recipeCost = require('./recipeCost');
const allocations = require('./allocations');
const { simulateSale } = require('./src/pos/simulator');
const settingsController = require('./src/settings/settings.controller');
const permissionsController = require('./src/permissions/permissions.controller');
const permissionsService = require('./src/permissions/permissions.service');  // for health endpoint
const posActions = require('./src/posIntegration/posIntegration.actions');
const posSalesActions = require('./src/posSales/posSales.actions');
const stockIntakeActions = require('./src/stockIntake/stockIntake.actions');
const productBarcodeActions = require('./src/productBarcode/productBarcode.actions');
const packageActions = require('./src/inventoryPackages/package.actions');
const taxRateActions = require('./src/taxRates/taxRates.actions');
const recipeCategoryActions = require('./src/recipeCategories/recipeCategories.actions');

const app = express();

// ---------------------------------------------------------------
// CORS
// ---------------------------------------------------------------
const security = require('./src/middleware/security');
const allowedOrigins = security.allowedOrigins();
app.disable('x-powered-by');
app.use(require('./src/middleware/requestLog').middleware);   // one line per request: no query string, headers or bodies
app.use(security.securityHeaders);
app.use(security.hideServerErrors);

app.use(cors({
  origin: function (origin, callback) {
    if (!origin) return callback(null, true);
    if (allowedOrigins.includes(origin)) {
      return callback(null, true);
    }
    callback(new Error('Not allowed by CORS'));
  },
  methods: ['GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization', 'X-Background'],
  credentials: true,
  maxAge: 7200            // browsers cache the preflight, so the Authorization header costs one extra request per 2 h, not one per call
}));

// gzip/deflate every response over the default 1KB threshold - the
// JSON API responses (loadStock's 46KB uncompressed for 200 items,
// per the audit) are what this is actually for; server.js serves no
// static frontend files (the frontend is deployed separately), so
// there is nothing here to add Cache-Control/ETag static-asset rules
// to.
app.use(compression());

app.use(express.json());   // default 100 KB body limit kept (hostile oversize bodies get a 413)
app.use('/api', require('./src/middleware/rateLimit').middleware);   // generous global + stricter per-route request limits (429 + Retry-After)
// Platform error log (dormant unless PLATFORM_ADMIN_ENABLED=true): records 5xx responses only, never bodies/headers/tokens.
if (process.env.PLATFORM_ADMIN_ENABLED === 'true') app.use(require('./src/platform/errors').capture);

// ---------------------------------------------------------------
// Health endpoint – now includes permissions for session restoration
// ---------------------------------------------------------------
// Lightweight wake-up call: no database, no auth.
app.get('/api/ping', (req, res) => res.json({ ok: true }));

app.get('/api/health', async (req, res) => {
  try {
    await pool.query('SELECT 1');
    const token = tokenOf(req);
    if (token) {
      const session = await validateSession(token);
      if (session) {
        const userRes = await pool.query(
          `SELECT u.id, u.name, u.username, u.role, u.role_id, u.must_change_pin, u.is_owner, u.theme, r.name AS role_name, COALESCE(r.is_system, FALSE) AS role_is_system
           FROM users u LEFT JOIN roles r ON r.id = u.role_id WHERE u.id = $1`, [session.userId]);
        const user = userRes.rows[0] || null;
        if (user) user.role = (user.role_id ? user.role_is_system === true : user.role === 'manager') ? 'manager' : 'staff';
        const restaurant = await getRestaurant(session.restaurantId);
        const stRow = (await pool.query(`SELECT status FROM restaurants WHERE id = $1`, [session.restaurantId])).rows[0];
        const notApproved = !stRow || require('./auth').NOT_APPROVED.has(stRow.status);
        // Resolve permissions for the authenticated user (by role_id)
        const permissions = await resolvePermissions(
          session.restaurantId, user && user.role_id, user && user.role_is_system, user ? user.role : 'staff'
        );
        return res.json({
          ok: true,
          initialized: true,
          user: user ? { id: user.id, name: user.name, username: user.username, role: user.role || 'staff', roleId: user.role_id || null, isOwner: user.is_owner === true, theme: user.theme || null, roleName: user.role_name || (user.role === 'manager' ? 'Manager' : 'Staff') } : null,
          restaurant,
          permissions: notApproved ? {} : permissions,
          ...(notApproved ? { onboarding: { status: stRow ? stRow.status : 'pending' } } : {}),
          ...(user && user.must_change_pin ? { mustChangePin: true } : {}),
          ...(notApproved ? {} : await require('./src/support/extras').forSession(session.restaurantId, !!(user && user.is_owner)))
        });
      } else {
        return res.json({ ok: false, code: 'UNAUTHORIZED', error: 'Invalid or expired token.' });
      }
    }
    res.json({ ok: true, initialized: true });
  } catch (err) {
    res.status(500).json({ ok: false, initialized: false, error: 'Database unavailable' });
  }
});

// ---------------------------------------------------------------
// getConfig – returns restaurant name (global if no auth, or first restaurant)
// ---------------------------------------------------------------
app.get('/api/getConfig', async (req, res) => {
  try {
    const settingRes = await pool.query(`SELECT value FROM settings WHERE key = 'requireAuth'`);
    const requireAuthSetting = settingRes.rows.length > 0 ? settingRes.rows[0].value : 'false';
    if (process.env.NODE_ENV !== 'production' && requireAuthSetting !== 'true') {
      const restRes = await pool.query(`SELECT display_name, name FROM restaurants ORDER BY created_at LIMIT 1`);
      const name = restRes.rows.length > 0
        ? (restRes.rows[0].display_name || restRes.rows[0].name || 'Stock Counter')
        : 'Stock Counter';
      return res.json({ ok: true, restaurantName: name });
    }
    res.json({ ok: true, restaurantName: 'Stock Counter' });
  } catch (err) {
    res.status(500).json({ ok: false, code: 'SERVER_ERROR', error: 'Something went wrong.' });
  }
});

// ---------------------------------------------------------------
// Auth routes (no action parameter)
// ---------------------------------------------------------------
app.post('/api/login', login);

// My account and the restaurant's own team chat: any signed-in active member, own restaurant only (no platform code path reaches them).
app.use('/api/account', require('./src/account/account.routes'));
app.use('/api/team', require('./src/team/team.routes'));

// Platform admin (dormant: with PLATFORM_ADMIN_ENABLED not "true" no platform route exists at all).
if (process.env.PLATFORM_ADMIN_ENABLED === 'true') {
  app.use('/api/platform-invite', require('./src/platform/invites.public'));
  app.use('/api/platform', require('./src/platform/routes'));
  app.use('/api/support', require('./src/support/routes'));
  require('./src/platform/onboarding.service').startRetention();   // hourly: delete declined requests past their date (never pending ones)
  app.use('/api/onboarding', require('./src/onboarding/routes').pub);   // public registration (no session)
  app.use('/api/onboarding', require('./src/onboarding/routes').me);    // the applicant's status screen (session + gate allow-list)
}

// ---------------------------------------------------------------
// Configuration endpoint – public (units, adjustment reasons)
// ---------------------------------------------------------------
app.get('/api/config', async (req, res) => {
  try {
    const unitsRes = await pool.query(
      `SELECT value, display_name AS label FROM inventory_units WHERE enabled = TRUE ORDER BY sort_order ASC`
    );
    const reasonsRes = await pool.query(
      `SELECT value, display_name AS label, direction, requires_note AS "requiresNote"
       FROM inventory_adjustment_reasons
       WHERE enabled = TRUE AND COALESCE(is_system, FALSE) = FALSE
       ORDER BY direction, sort_order ASC`
    );

    const increaseReasons = [];
    const decreaseReasons = [];
    for (const row of reasonsRes.rows) {
      if (row.direction === 'increase') increaseReasons.push({ value: row.value, label: row.label, requiresNote: row.requiresNote });
      else if (row.direction === 'decrease') decreaseReasons.push({ value: row.value, label: row.label, requiresNote: row.requiresNote });
    }

    res.json({
      ok: true,
      inventory: {
        units: unitsRes.rows,
        adjustmentReasons: {
          increase: increaseReasons,
          decrease: decreaseReasons
        }
      }
    });
  } catch (err) {
    console.error('config error:', err);
    res.status(500).json({ ok: false, code: 'SERVER_ERROR', error: err.message });
  }
});
app.post('/api/logout', logout);
app.post('/api/change-pin', (req, res, next) => requireAuth(req, res, () => changePin(req, res).catch(next)));
// Keep-alive: requireAuth refreshes the session; force the write so it always lands.
app.post('/api/session/touch', requireAuth, (req, res) => {
  if (req.sessionToken) touchSession(req.sessionToken, 0, true);
  res.json({ ok: true, idleMinutes: sessionIdleMinutes });
});

// ---------------------------------------------------------------
// Main API router – matches old frontend ?action=... or body.action
// ---------------------------------------------------------------
app.all('/api', async (req, res, next) => {
  try {
    const action = req.body.action || req.query.action || '';
    switch (action) {
      // ---------- Inventory (staff accessible) ----------
      case 'loadStock':
        requireAuth(req, res, () => requirePermission('inventory', 'view')(req, res, () => inventory.loadStock(req, res)));
        break;
      case 'saveStock':
        requireAuth(req, res, () => {
          requirePermission('inventory', 'save')(req, res, () => inventory.saveStock(req, res));
        });
        break;

      // ---------- Inventory management (manager only) ----------
      case 'addCustomItem':
        requireAuth(req, res, () => {
          requirePermission('inventory', 'add')(req, res, () => inventory.addCustomItem(req, res));
        });
        break;
      case 'updateItem':
        requireAuth(req, res, () => {
          requirePermission('inventory', 'edit')(req, res, () => inventory.updateItem(req, res));
        });
        break;
      case 'deleteItem':
        requireAuth(req, res, () => {
          requirePermission('inventory', 'delete')(req, res, () => inventory.deleteItem(req, res));
        });
        break;
      case 'restoreItem':
        requireAuth(req, res, () => {
          requirePermission('inventory', 'edit')(req, res, () => inventory.restoreItem(req, res));
        });
        break;

      // ---------- Category management (manager only) ----------
      case 'addCategory':
        requireAuth(req, res, () => {
          requirePermission('categories', 'add')(req, res, () => inventory.addCategory(req, res));
        });
        break;
      case 'updateCategory':
        requireAuth(req, res, () => {
          requirePermission('categories', 'edit')(req, res, () => inventory.updateCategory(req, res));
        });
        break;
      case 'deleteCategory':
        requireAuth(req, res, () => {
          requirePermission('categories', 'delete')(req, res, () => inventory.deleteCategory(req, res));
        });
        break;
      case 'restoreCategory':
        requireAuth(req, res, () => {
          requirePermission('categories', 'edit')(req, res, () => inventory.restoreCategory(req, res));
        });
        break;

      // ---------- Recipes ----------
      case 'listRecipes':
        requireAuth(req, res, () => requirePermission('recipes', 'view')(req, res, () => recipes.listRecipes(req, res)));
        break;
      case 'getRecipe':
        requireAuth(req, res, () => requirePermission('recipes', 'view')(req, res, () => recipes.getRecipe(req, res)));
        break;
      case 'createRecipe':
        requireAuth(req, res, () => {
          requirePermission('recipes', 'create')(req, res, () => recipes.createRecipe(req, res));
        });
        break;
      case 'updateRecipe':
        requireAuth(req, res, () => {
          requirePermission('recipes', 'edit')(req, res, () => recipes.updateRecipe(req, res));
        });
        break;
      case 'deleteRecipe':
        requireAuth(req, res, () => {
          requirePermission('recipes', 'delete')(req, res, () => recipes.deleteRecipe(req, res));
        });
        break;
      case 'listRecipeCategories':
        requireAuth(req, res, () => recipeCategoryActions.list(req, res));
        break;
      case 'createRecipeCategory':
        requireAuth(req, res, () => {
          requirePermission('recipes', 'create')(req, res, () => recipeCategoryActions.create(req, res));
        });
        break;
      case 'renameRecipeCategory':
        requireAuth(req, res, () => {
          requirePermission('recipes', 'edit')(req, res, () => recipeCategoryActions.rename(req, res));
        });
        break;
      case 'deleteRecipeCategory':
        requireAuth(req, res, () => {
          requirePermission('recipes', 'edit')(req, res, () => recipeCategoryActions.remove(req, res));
        });
        break;
      case 'recordSale':
        requireAuth(req, res, () => {
          requirePermission('pos', 'sale')(req, res, () => recipes.recordSale(req, res));
        });
        break;
      case 'getRecipeCost':
        requireAuth(req, res, () => requirePermission('recipes', 'view')(req, res, () => recipeCost.getRecipeCost(req, res)));
        break;
      case 'saveRecipeCosting':
        requireAuth(req, res, () => {
          requirePermission('recipes', 'edit')(req, res, () => recipeCost.saveRecipeCosting(req, res));
        });
        break;
      case 'setIngredientCost':
        requireAuth(req, res, () => {
          requirePermission('recipes', 'edit')(req, res, () => recipeCost.setIngredientCost(req, res));
        });
        break;

      // ---------- Allocations (staff accessible) ----------
      case 'listPendingAllocations':
        requireAuth(req, res, () => requirePermission('allocations', 'list')(req, res, () => allocations.listPendingAllocations(req, res)));
        break;
      case 'getPendingAllocationDetails':
        requireAuth(req, res, () => requirePermission('allocations', 'details')(req, res, () => allocations.getPendingAllocationDetails(req, res)));
        break;
      case 'resolvePendingAllocation':
        requireAuth(req, res, () => requirePermission('allocations', 'resolve')(req, res, () => allocations.resolvePendingAllocation(req, res)));
        break;

      // ---------- Admin only (use requirePermission) ----------
      case 'resetStock':
      case 'initializeDatabase':
      case 'seedDatabase':
        requireAuth(req, res, () => {
          requirePermission('settings', 'manage')(req, res, () => {
            res.json({ ok: false, code: 'NOT_IMPLEMENTED', error: 'Endpoint will be added in a later phase.' });
          });
        });
        break;

      case 'getConfig':
      case 'exportInventory':
        requireAuth(req, res, () => res.json({ ok: false, code: 'NOT_IMPLEMENTED', error: 'Endpoint will be added in a later phase.' }));
        break;

      default:
        res.status(400).json({ ok: false, code: 'UNKNOWN_ACTION', error: `Unknown action: ${action}` });
    }
  } catch (err) {
    next(err);
  }
});

// ---------------------------------------------------------------
// POS test endpoint
// ---------------------------------------------------------------
// The POS simulator is a development tool: in production it does not exist (it would let a staff token inject fake sales).
app.post('/api/pos/testSale', (req, res, next) => {
  if (process.env.NODE_ENV === 'production' && process.env.ALLOW_POS_SIMULATOR !== 'true') return res.status(404).json({ ok: false, code: 'NOT_FOUND', error: 'Not found.' });
  requireAuth(req, res, () => requirePermission('pos', 'sale')(req, res, () => {
    const { productId, productName, quantity } = req.body;
    if (!productId || !quantity) {
      return res.json({ ok: false, code: 'VALIDATION_ERROR', error: 'productId and quantity are required' });
    }
    simulateSale(productId, productName, quantity, new Date().toISOString(), req, res);
  }));
});

// ---------------------------------------------------------------
// POS Integration – backend‑owned actions (manager only)
// ---------------------------------------------------------------
app.post('/api/pos/connect', (req, res, next) => {
  requireAuth(req, res, () => {
    requirePermission('settings', 'manage')(req, res, () => posActions.connect(req, res));
  });
});

app.post('/api/pos/disconnect', (req, res, next) => {
  requireAuth(req, res, () => {
    requirePermission('settings', 'manage')(req, res, () => posActions.disconnect(req, res));
  });
});

app.post('/api/pos/sync', (req, res, next) => {
  requireAuth(req, res, () => {
    requirePermission('settings', 'manage')(req, res, () => posActions.sync(req, res));
  });
});

// ---------- POS Sales Summary (manager only) ----------
app.get('/api/pos/sales', (req, res, next) => {
  requireAuth(req, res, () => {
    requirePermission('sales', 'view')(req, res, () => posSalesActions.getSalesSummary(req, res));
  });
});

// ---------- Sales Import (manager only) ----------
const posSalesImportActions = require('./src/posSalesImport/posSalesImport.actions');

const salesRecords = require('./src/posSales/salesRecords');
const servingUnits = require('./src/servingUnits/servingUnits');
const waitingSales = require('./src/posSales/waitingSales');
const adjustments = require('./adjustments');
const reports = require('./src/reports/reports.actions');
['sales', 'decreases', 'increases', 'movement', 'waiting'].forEach((name) => {
  app.get(`/api/reports/${name}`, (req, res) => {
    requireAuth(req, res, () => requirePermission('reports', 'view')(req, res, () => reports[name](req, res)));
  });
});
app.get('/api/inventory/adjustments', (req, res) => {
  requireAuth(req, res, () => requirePermission('inventory', 'view')(req, res, () => adjustments.list(req, res)));
});
app.post('/api/inventory/adjustments/:id/reverse', (req, res) => {
  requireAuth(req, res, () => requirePermission('inventory', 'reverse')(req, res, () => adjustments.reverse(req, res)));
});
[['get', 'waiting', 'list'], ['post', 'waiting/preview', 'preview'], ['post', 'waiting/apply', 'apply']].forEach(([method, route, fn]) => {
  app[method](`/api/pos/sales/${route}`, (req, res) => {
    requireAuth(req, res, () => {
      requirePermission(method === 'get' ? 'sales' : 'settings', method === 'get' ? 'view' : 'manage')(req, res, () => waitingSales[fn](req, res));
    });
  });
});
[['records', 'list'], ['records/export', 'exportCsv'], ['records/group-lines', 'groupLines'], ['records/staff', 'staff'], ['records/categories', 'categories'], ['records/unmapped', 'unmapped'], ['records/import-lines', 'importLines']].forEach(([route, fn]) => {
  app.get(`/api/pos/sales/${route}`, (req, res) => {
    requireAuth(req, res, () => {
      requirePermission('sales', 'view')(req, res, () => salesRecords[fn](req, res));
    });
  });
});

app.get('/api/pos/sales/import/history', (req, res, next) => {
  requireAuth(req, res, () => {
    requirePermission('sales', 'view')(req, res, () => posSalesImportActions.history(req, res));
  });
});

app.post('/api/pos/sales/import/preview', (req, res, next) => {
  requireAuth(req, res, () => {
    requirePermission('settings', 'manage')(req, res, () => posSalesImportActions.preview(req, res));
  });
});

app.post('/api/pos/sales/mappings', (req, res, next) => {
  requireAuth(req, res, () => {
    requirePermission('settings', 'manage')(req, res, () => posSalesImportActions.saveMapping(req, res));
  });
});

app.post('/api/pos/sales/import/apply', (req, res, next) => {
  requireAuth(req, res, () => {
    requirePermission('settings', 'manage')(req, res, () => posSalesImportActions.apply(req, res));
  });
});

app.get('/api/pos/sales/import/overlaps', (req, res, next) => {
  requireAuth(req, res, () => {
    requirePermission('settings', 'manage')(req, res, () => posSalesImportActions.overlaps(req, res));
  });
});

app.post('/api/pos/sales/import/:id/period', (req, res, next) => {
  requireAuth(req, res, () => {
    requirePermission('settings', 'manage')(req, res, () => posSalesImportActions.updatePeriod(req, res));
  });
});

app.post('/api/pos/sales/import/:id/cancel', (req, res, next) => {
  requireAuth(req, res, () => {
    requirePermission('settings', 'manage')(req, res, () => posSalesImportActions.cancel(req, res));
  });
});

// ---------------------------------------------------------------
// Settings routes (manager only)
// ---------- House-made preps: batches ----------
const prepsActions = require('./src/preps/preps.actions');
app.post('/api/recipes/:id/batch', (req, res) => {
  requireAuth(req, res, () => requirePermission('recipes', 'batch')(req, res, () => prepsActions.makeBatch(req, res)));
});
app.get('/api/recipes/:id/batches', (req, res) => {
  requireAuth(req, res, () => requirePermission('recipes', 'view')(req, res, () => prepsActions.listBatches(req, res)));
});
app.post('/api/prep-batches/:id/reverse', (req, res) => {
  requireAuth(req, res, () => requirePermission('recipes', 'batch')(req, res, () => prepsActions.reverseBatch(req, res)));
});

// ---------------------------------------------------------------
const auditActions = require('./src/audit/audit.actions');
app.get('/api/audit/logs', (req, res) => {
  requireAuth(req, res, () => {
    requirePermission('audit', 'view')(req, res, () => auditActions.list(req, res));
  });
});
app.get('/api/audit/actions', (req, res) => {
  requireAuth(req, res, () => {
    requirePermission('audit', 'view')(req, res, () => auditActions.actions(req, res));
  });
});

app.get('/api/settings', (req, res, next) => {
  requireAuth(req, res, () => {
    requirePermission('settings', 'manage')(req, res, () => settingsController.getAll(req, res));
  });
});

app.patch('/api/settings/:section', (req, res, next) => {
  requireAuth(req, res, () => {
    requirePermission('settings', 'manage')(req, res, () => settingsController.patchSection(req, res));
  });
});

// ---------- Stock Intake (manager only) ----------
app.get('/api/stock-intake', (req, res, next) => {
  requireAuth(req, res, () => {
    requirePermission('intake', 'view')(req, res, () => stockIntakeActions.list(req, res));
  });
});

app.post('/api/stock-intake/preview', (req, res, next) => {
  requireAuth(req, res, () => {
    requirePermission('intake', 'create')(req, res, () => stockIntakeActions.preview(req, res));
  });
});

app.post('/api/stock-intake', (req, res, next) => {
  requireAuth(req, res, () => {
    requirePermission('intake', 'create')(req, res, () => stockIntakeActions.create(req, res));
  });
});

app.patch('/api/stock-intake/:id', (req, res, next) => {
  requireAuth(req, res, () => {
    requirePermission('intake', 'edit')(req, res, () => stockIntakeActions.update(req, res));
  });
});

app.post('/api/stock-intake/:id/cancel', (req, res, next) => {
  requireAuth(req, res, () => {
    requirePermission('intake', 'edit')(req, res, () => stockIntakeActions.cancel(req, res));
  });
});

// ---------- Barcode lookup (manager only) ----------
app.post('/api/stock-intake/barcode/lookup', (req, res, next) => {
  requireAuth(req, res, () => {
    requirePermission('intake', 'create')(req, res, () => productBarcodeActions.lookup(req, res));
  });
});

// ---------- Package Management (manager only) ----------
app.get('/api/packages', (req, res, next) => {
  requireAuth(req, res, () => {
    requirePermission('settings', 'manage')(req, res, () => packageActions.list(req, res));
  });
});

app.post('/api/packages', (req, res, next) => {
  requireAuth(req, res, () => {
    requirePermission('settings', 'manage')(req, res, () => packageActions.create(req, res));
  });
});

app.patch('/api/packages/:id', (req, res, next) => {
  requireAuth(req, res, () => {
    requirePermission('settings', 'manage')(req, res, () => packageActions.update(req, res));
  });
});

app.delete('/api/packages/:id', (req, res, next) => {
  requireAuth(req, res, () => {
    requirePermission('settings', 'manage')(req, res, () => packageActions.remove(req, res));
  });
});

// ---------- Serving units (read: any signed-in user, write: settings manager) ----------
app.post('/api/pos/sales/import/confirm-names', (req, res) => {
  requireAuth(req, res, () => requirePermission('settings', 'manage')(req, res, () => posSalesImportActions.confirmNames(req, res)));
});
app.get('/api/serving-units', (req, res) => { requireAuth(req, res, () => servingUnits.list(req, res)); });
[['post', '/api/serving-units', 'create'], ['put', '/api/serving-units/:id', 'update'], ['delete', '/api/serving-units/:id', 'remove']].forEach(([method, route, fn]) => {
  app[method](route, (req, res) => {
    requireAuth(req, res, () => requirePermission('settings', 'manage')(req, res, () => servingUnits[fn](req, res)));
  });
});

// ---------- Tax rates (manager only) ----------
app.get('/api/tax-rates', (req, res, next) => {
  requireAuth(req, res, () => {
    requirePermission('settings', 'manage')(req, res, () => taxRateActions.list(req, res));
  });
});

app.post('/api/tax-rates', (req, res, next) => {
  requireAuth(req, res, () => {
    requirePermission('settings', 'manage')(req, res, () => taxRateActions.create(req, res));
  });
});

app.patch('/api/tax-rates/:id', (req, res, next) => {
  requireAuth(req, res, () => {
    requirePermission('settings', 'manage')(req, res, () => taxRateActions.update(req, res));
  });
});

app.delete('/api/tax-rates/:id', (req, res, next) => {
  requireAuth(req, res, () => {
    requirePermission('settings', 'manage')(req, res, () => taxRateActions.remove(req, res));
  });
});

// ---------- Permission management (manager only) ----------
app.get('/api/permissions', (req, res, next) => {
  requireAuth(req, res, () => {
    requirePermission('settings', 'manage')(req, res, () => permissionsController.getPermissions(req, res));
  });
});

app.patch('/api/permissions', (req, res, next) => {
  requireAuth(req, res, () => {
    requirePermission('settings', 'manage')(req, res, () => permissionsController.patchPermissions(req, res));
  });
});

const staffActions = require('./src/staff/staff.actions');

// ---------- Staff Management (manager only) ----------
app.get('/api/staff', (req, res, next) => {
  requireAuth(req, res, () => {
    requirePermission('staff', 'view')(req, res, () => staffActions.list(req, res));
  });
});

app.post('/api/staff', (req, res, next) => {
  requireAuth(req, res, () => {
    requirePermission('staff', 'create')(req, res, () => staffActions.create(req, res));
  });
});

app.get('/api/staff/username-preview', (req, res, next) => {
  requireAuth(req, res, () => {
    requirePermission('staff', 'create')(req, res, () => staffActions.usernamePreview(req, res));
  });
});

// ---------- Roles (custom roles + their switches) ----------
const rolesActions = require('./src/roles/roles.actions');
[['get', '/api/roles', 'list'], ['post', '/api/roles', 'create'], ['patch', '/api/roles/:id', 'rename'],
 ['delete', '/api/roles/:id', 'remove'], ['get', '/api/roles/:id/permissions', 'getPermissions'],
 ['put', '/api/roles/:id/permissions', 'savePermissions']].forEach(([method, route, fn]) => {
  app[method](route, (req, res) => {
    requireAuth(req, res, () => requirePermission('settings', 'manage')(req, res, () => rolesActions[fn](req, res)));
  });
});

app.post('/api/staff/:id/unlock', (req, res) => {
  requireAuth(req, res, () => {
    requirePermission('staff', 'edit')(req, res, () => staffActions.unlock(req, res));
  });
});

app.delete('/api/staff/:id', (req, res, next) => {
  requireAuth(req, res, () => {
    requirePermission('staff', 'edit')(req, res, () => staffActions.remove(req, res));
  });
});

app.get('/api/staff/:id/history', (req, res, next) => {
  requireAuth(req, res, () => {
    requirePermission('staff', 'edit')(req, res, () => staffActions.historyCheck(req, res));
  });
});

app.patch('/api/staff/:id', (req, res, next) => {
  requireAuth(req, res, () => {
    requirePermission('staff', 'edit')(req, res, () => staffActions.update(req, res));
  });
});

// ---------------------------------------------------------------
// Error handling
// ---------------------------------------------------------------
app.use(security.errorHandler);

const PORT = process.env.PORT || 3000;

async function start() {
  try {
    await runMigrations();
    const server = app.listen(PORT, () => {
      console.log(`Server running on port ${PORT}`);
    });
    require('./src/support/hub').attach(server, { cors: { origin: allowedOrigins, credentials: true } });
  } catch (err) {
    console.error('Failed to start server:', err);
    process.exit(1);
  }
}

if (require.main === module) start();

module.exports = { app, start };
