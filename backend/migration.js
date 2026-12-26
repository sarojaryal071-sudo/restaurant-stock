const { query, transaction } = require('./database');

async function runMigrations() {
  console.log('Running database migrations...');

  await transaction(async (tx) => {
    // --- Restaurants ---
    await tx(`
      CREATE TABLE IF NOT EXISTS restaurants (
        id UUID PRIMARY KEY,
        name TEXT NOT NULL,
        display_name TEXT,
        logo_url TEXT,
        theme_color TEXT,
        address TEXT,
        phone TEXT,
        is_active BOOLEAN DEFAULT TRUE,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      );
    `);
    

    // --- Users ---
    await tx(`
      CREATE TABLE IF NOT EXISTS users (
        id UUID PRIMARY KEY,
        name TEXT NOT NULL,
        email TEXT,
        role TEXT NOT NULL DEFAULT 'staff',
        restaurant_id UUID REFERENCES restaurants(id),
        password_hash TEXT,
        created_at TIMESTAMPTZ DEFAULT NOW()
      );
    `);
    await tx(`CREATE INDEX IF NOT EXISTS idx_users_password_hash ON users(password_hash);`);

    // --- Sessions ---
    await tx(`
      CREATE TABLE IF NOT EXISTS sessions (
        id UUID PRIMARY KEY,
        user_id UUID REFERENCES users(id) ON DELETE CASCADE,
        restaurant_id UUID REFERENCES restaurants(id),
        token TEXT UNIQUE NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        expires_at TIMESTAMPTZ NOT NULL
      );
    `);
    await tx(`CREATE INDEX IF NOT EXISTS idx_sessions_token ON sessions(token);`);
    // Idle expiry: the last user-driven request on this session.
    await tx(`ALTER TABLE sessions ADD COLUMN IF NOT EXISTS last_activity_at TIMESTAMPTZ DEFAULT NOW();`);

    // --- Categories ---
    await tx(`
      CREATE TABLE IF NOT EXISTS categories (
        id UUID PRIMARY KEY,
        name TEXT NOT NULL,
        restaurant_id UUID REFERENCES restaurants(id),
        sort_order INTEGER DEFAULT 0,
        is_deleted BOOLEAN DEFAULT FALSE,
        created_at TIMESTAMPTZ DEFAULT NOW()
      );
    `);
    await tx(`CREATE INDEX IF NOT EXISTS idx_categories_restaurant ON categories(restaurant_id, sort_order);`);

    // --- Items ---
    await tx(`
      CREATE TABLE IF NOT EXISTS items (
        id UUID PRIMARY KEY,
        name TEXT NOT NULL,
        category_id UUID REFERENCES categories(id),
        unit TEXT,
        default_quantity DECIMAL(10,2) DEFAULT 0,
        restaurant_id UUID REFERENCES restaurants(id),
        is_default BOOLEAN DEFAULT TRUE,
        is_deleted BOOLEAN DEFAULT FALSE,
        container_volume INTEGER,
        created_at TIMESTAMPTZ DEFAULT NOW()
      );
    `);
    await tx(`CREATE INDEX IF NOT EXISTS idx_items_category_restaurant ON items(category_id, restaurant_id);`);

    // --- Stocks ---
    await tx(`
      CREATE TABLE IF NOT EXISTS stocks (
        id UUID PRIMARY KEY,
        item_id UUID REFERENCES items(id) ON DELETE CASCADE,
        restaurant_id UUID REFERENCES restaurants(id),
        quantity DECIMAL(10,2) DEFAULT 0,
        updated_at TIMESTAMPTZ DEFAULT NOW()
      );
    `);
    await tx(`CREATE INDEX IF NOT EXISTS idx_stocks_item_restaurant ON stocks(item_id, restaurant_id);`);

    // --- Recipes ---
    await tx(`
      CREATE TABLE IF NOT EXISTS recipes (
        id UUID PRIMARY KEY,
        name TEXT NOT NULL,
        description TEXT,
        glass TEXT,
        method TEXT,
        garnish TEXT,
        is_active BOOLEAN DEFAULT TRUE,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      );
    `);
    // Add restaurant_id if missing (migration for existing databases)
    await tx(`ALTER TABLE recipes ADD COLUMN IF NOT EXISTS restaurant_id UUID REFERENCES restaurants(id);`);
    // User-managed recipe categories (no seed rows).
    await tx(`
      CREATE TABLE IF NOT EXISTS recipe_categories (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        restaurant_id UUID NOT NULL REFERENCES restaurants(id),
        name TEXT NOT NULL,
        sort_order INTEGER DEFAULT 0,
        created_at TIMESTAMPTZ DEFAULT NOW()
      );
    `);
    await tx(`CREATE UNIQUE INDEX IF NOT EXISTS idx_recipe_categories_name ON recipe_categories (restaurant_id, lower(name));`);
    await tx(`ALTER TABLE recipes ADD COLUMN IF NOT EXISTS category_id UUID REFERENCES recipe_categories(id);`);
    await tx(`CREATE INDEX IF NOT EXISTS idx_recipes_restaurant ON recipes(restaurant_id);`);

    // --- Recipe Ingredients ---
    await tx(`
      CREATE TABLE IF NOT EXISTS recipe_ingredients (
        id UUID PRIMARY KEY,
        recipe_id UUID REFERENCES recipes(id) ON DELETE CASCADE,
        inventory_item_id UUID REFERENCES items(id),
        ingredient_name TEXT,
        amount DECIMAL(10,2),
        unit TEXT
      );
    `);
    await tx(`CREATE INDEX IF NOT EXISTS idx_recipe_ingredients_recipe ON recipe_ingredients(recipe_id);`);

    // --- Logs ---
    await tx(`
      CREATE TABLE IF NOT EXISTS logs (
        id UUID PRIMARY KEY,
        action TEXT,
        details TEXT,
        user_id UUID REFERENCES users(id),
        restaurant_id UUID REFERENCES restaurants(id),
        timestamp TIMESTAMPTZ DEFAULT NOW()
      );
    `);
    await tx(`CREATE INDEX IF NOT EXISTS idx_logs_timestamp ON logs(timestamp);`);
    await tx(`CREATE INDEX IF NOT EXISTS idx_logs_restaurant_ts ON logs(restaurant_id, timestamp DESC);`);

    // --- Settings ---
    await tx(`
      CREATE TABLE IF NOT EXISTS settings (
        key TEXT PRIMARY KEY,
        value TEXT
      );
    `);

    // Insert default settings if missing
    await tx(
      `INSERT INTO settings (key, value)
       VALUES ($1, $2)
       ON CONFLICT (key) DO NOTHING`,
      ['requireAuth', 'false']
    );

    // -----------------------------------------------------------------
    // FIX: allow recipe_ingredients.inventory_item_id to be set to NULL
    // -----------------------------------------------------------------
    const constraintCheck = await tx(`
      SELECT confdeltype
      FROM pg_constraint
      WHERE conname = 'recipe_ingredients_inventory_item_id_fkey'
    `);
    if (constraintCheck.rows.length > 0 && constraintCheck.rows[0].confdeltype !== 'n') {
      await tx(`ALTER TABLE recipe_ingredients DROP CONSTRAINT recipe_ingredients_inventory_item_id_fkey`);
      await tx(`ALTER TABLE recipe_ingredients ADD CONSTRAINT recipe_ingredients_inventory_item_id_fkey
                FOREIGN KEY (inventory_item_id) REFERENCES items(id) ON DELETE SET NULL`);
    }

    // =================================================================
    // NEW TABLES for POS shortage resolution
    // =================================================================
    await tx(`
      CREATE TABLE IF NOT EXISTS pending_allocations (
        id UUID PRIMARY KEY,
        restaurant_id UUID REFERENCES restaurants(id),
        recipe_id UUID REFERENCES recipes(id),
        recipe_name TEXT,
        inventory_category_id UUID REFERENCES categories(id),
        inventory_category_name TEXT,
        required_quantity DECIMAL(10,2),
        unit TEXT,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        resolved BOOLEAN DEFAULT FALSE,
        resolved_at TIMESTAMPTZ,
        resolved_by UUID REFERENCES users(id)
      );
    `);
    await tx(`CREATE INDEX IF NOT EXISTS idx_pending_allocations_restaurant ON pending_allocations(restaurant_id, resolved);`);

    await tx(`
      CREATE TABLE IF NOT EXISTS pending_allocation_details (
        id UUID PRIMARY KEY,
        pending_allocation_id UUID REFERENCES pending_allocations(id) ON DELETE CASCADE,
        recipe_id UUID REFERENCES recipes(id),
        recipe_name TEXT,
        inventory_item_id UUID REFERENCES items(id),
        inventory_item_name TEXT,
        quantity DECIMAL(10,2),
        unit TEXT,
        created_at TIMESTAMPTZ DEFAULT NOW()
      );
    `);
    await tx(`CREATE INDEX IF NOT EXISTS idx_pending_alloc_details_parent ON pending_allocation_details(pending_allocation_id);`);

    await tx(`
      CREATE TABLE IF NOT EXISTS allocation_logs (
        id UUID PRIMARY KEY,
        pending_allocation_id UUID REFERENCES pending_allocations(id) ON DELETE CASCADE,
        old_inventory_item_id UUID REFERENCES items(id),
        new_inventory_item_id UUID REFERENCES items(id),
        quantity DECIMAL(10,2),
        resolved_by UUID REFERENCES users(id),
        resolved_at TIMESTAMPTZ DEFAULT NOW()
      );
    `);
    await tx(`CREATE INDEX IF NOT EXISTS idx_allocation_logs_parent ON allocation_logs(pending_allocation_id);`);

    // -----------------------------------------------------------------
    // RBAC: upgrade existing admin roles to manager, ensure default is 'staff'
    // -----------------------------------------------------------------
    await tx(`ALTER TABLE users ALTER COLUMN role SET DEFAULT 'staff'`);
    await tx(`UPDATE users SET role = 'manager' WHERE role = 'admin'`);

    // -----------------------------------------------------------------
    // Staff Management: is_active column
    // -----------------------------------------------------------------
    await tx(`ALTER TABLE users ADD COLUMN IF NOT EXISTS is_active BOOLEAN NOT NULL DEFAULT TRUE`);

    // Remove old global PIN uniqueness constraint if present
    await tx(`ALTER TABLE users DROP CONSTRAINT IF EXISTS unique_user_pin`);

    // Add username column (unique, indexed)
    await tx(`ALTER TABLE users ADD COLUMN IF NOT EXISTS username TEXT`);
    await tx(`CREATE INDEX IF NOT EXISTS idx_users_username ON users(username)`);

    // Add restaurant_code column (unique)
    await tx(`ALTER TABLE restaurants ADD COLUMN IF NOT EXISTS restaurant_code TEXT`);
    await tx(`CREATE INDEX IF NOT EXISTS idx_restaurants_code ON restaurants(restaurant_code)`);

    // Generate restaurant_code for existing restaurants – ensure uniqueness
    const restRows = await tx(`SELECT id, name FROM restaurants WHERE restaurant_code IS NULL`);
    for (const row of restRows.rows) {
      const base = row.name.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 30) || 'restaurant';
      let code = base;
      let counter = 1;
      while (true) {
        const exists = await tx(`SELECT id FROM restaurants WHERE restaurant_code = $1 AND id <> $2`, [code, row.id]);
        if (exists.rows.length === 0) break;
        code = base + counter;
        counter++;
      }
      await tx(`UPDATE restaurants SET restaurant_code = $1 WHERE id = $2`, [code, row.id]);
    }

    // Now all codes are unique – safe to add the constraint
    const restCodeCon = await tx(`
      SELECT 1 FROM pg_constraint
      WHERE conname = 'unique_restaurant_code' AND conrelid = 'restaurants'::regclass
    `);
    if (restCodeCon.rows.length === 0) {
      await tx(`ALTER TABLE restaurants ADD CONSTRAINT unique_restaurant_code UNIQUE (restaurant_code)`);
    }

    // Generate username for existing users
    const userRows = await tx(`
      SELECT u.id, u.name, r.restaurant_code
      FROM users u
      JOIN restaurants r ON u.restaurant_id = r.id
      WHERE u.username IS NULL
    `);
    for (const user of userRows.rows) {
      const base = user.name.toLowerCase().replace(/[^a-z0-9]/g, '') + '@' + user.restaurant_code;
      let username = base;
      let counter = 1;
      while (true) {
        const exists = await tx(`SELECT id FROM users WHERE username = $1 AND id <> $2`, [username, user.id]);
        if (exists.rows.length === 0) break;
        username = base.replace('@', counter + '@');
        counter++;
      }
      await tx(`UPDATE users SET username = $1 WHERE id = $2`, [username, user.id]);
    }

    // Make username NOT NULL and add unique constraint (safe check)
    await tx(`ALTER TABLE users ALTER COLUMN username SET NOT NULL`);

    const usernameCon = await tx(`
      SELECT 1 FROM pg_constraint
      WHERE conname = 'unique_username' AND conrelid = 'users'::regclass
    `);
    if (usernameCon.rows.length === 0) {
      await tx(`ALTER TABLE users ADD CONSTRAINT unique_username UNIQUE (username)`);
    }
    
    // --- Restaurant Settings ---
    await tx(`
      CREATE TABLE IF NOT EXISTS restaurant_settings (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        restaurant_id UUID REFERENCES restaurants(id),
        key TEXT NOT NULL,
        value JSONB NOT NULL DEFAULT '{}',
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW(),
        UNIQUE (restaurant_id, key)
      );
    `);
    await tx(`CREATE INDEX IF NOT EXISTS idx_restaurant_settings_restaurant ON restaurant_settings(restaurant_id);`);

    // =================================================================
    // POS Integration table (simplified schema)
    // =================================================================
    await tx(`
      CREATE TABLE IF NOT EXISTS pos_integrations (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        restaurant_id UUID REFERENCES restaurants(id) ON DELETE CASCADE,
        provider TEXT DEFAULT 'None',
        status TEXT DEFAULT 'Disconnected',
        last_sync TIMESTAMPTZ,
        configuration JSONB DEFAULT '{}',
        statistics JSONB DEFAULT '{}',
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW(),
        UNIQUE(restaurant_id)
      );
    `);
    await tx(`CREATE INDEX IF NOT EXISTS idx_pos_integrations_restaurant ON pos_integrations(restaurant_id);`);

    // Migrate old columns if they still exist
    const posCols = await tx(`
      SELECT column_name
      FROM information_schema.columns
      WHERE table_name = 'pos_integrations'
        AND column_name IN ('provider_id','provider_name','connection_status','connect_status')
    `);
    if (posCols.rows.length > 0) {
      await tx(`ALTER TABLE pos_integrations ADD COLUMN IF NOT EXISTS provider TEXT DEFAULT 'None'`);
      await tx(`ALTER TABLE pos_integrations ADD COLUMN IF NOT EXISTS status TEXT DEFAULT 'Disconnected'`);
      await tx(`UPDATE pos_integrations SET provider = COALESCE(provider_name, provider_id, 'None')`);
      await tx(`UPDATE pos_integrations SET status = COALESCE(connection_status, 'Disconnected')`);
      await tx(`ALTER TABLE pos_integrations DROP COLUMN IF EXISTS provider_id`);
      await tx(`ALTER TABLE pos_integrations DROP COLUMN IF EXISTS provider_name`);
      await tx(`ALTER TABLE pos_integrations DROP COLUMN IF EXISTS connection_status`);
      await tx(`ALTER TABLE pos_integrations DROP COLUMN IF EXISTS connect_status`);
    }

    // Seed default POS integration for every restaurant
    const restaurantsForPos = await tx(`SELECT id FROM restaurants`);
    for (const rest of restaurantsForPos.rows) {
      await tx(
        `INSERT INTO pos_integrations (restaurant_id, provider, status, statistics)
         VALUES ($1, 'None', 'Disconnected', '{"totalSales":0,"lastSaleAt":null}')
         ON CONFLICT (restaurant_id) DO NOTHING`,
        [rest.id]
      );
    }

    // =================================================================
    // NEW PERMISSION SYSTEM
    // =================================================================

    // --- Permission Definitions (master list) ---
    await tx(`
      CREATE TABLE IF NOT EXISTS permission_definitions (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        module TEXT NOT NULL,
        permission TEXT NOT NULL,
        label TEXT NOT NULL,
        description TEXT DEFAULT '',
        sort_order INTEGER DEFAULT 0,
        enabled BOOLEAN NOT NULL DEFAULT TRUE,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW(),
        UNIQUE(module, permission)
      );
    `);
    await tx(`ALTER TABLE permission_definitions ADD COLUMN IF NOT EXISTS enabled BOOLEAN NOT NULL DEFAULT TRUE`);

    // Seed definitions
    const seedDefinitions = [
      ['inventory','view','View Inventory','Ability to view inventory items',1],
      ['inventory','save','Save Inventory','Ability to save stock quantities',2],
      ['inventory','add','Add Inventory Item','Ability to add new inventory items',3],
      ['inventory','edit','Edit Inventory Item','Ability to edit existing items',4],
      ['inventory','delete','Delete Inventory Item','Ability to delete items',5],
      ['recipes','view','View Recipes','Ability to view recipes',6],
      ['recipes','create','Create Recipe','Ability to create new recipes',7],
      ['recipes','edit','Edit Recipe','Ability to edit existing recipes',8],
      ['recipes','delete','Delete Recipe','Ability to delete recipes',9],
      ['categories','add','Add Category','Ability to add new categories',10],
      ['categories','edit','Edit Category','Ability to rename/reorder categories',11],
      ['categories','delete','Delete Category','Ability to delete categories',12],
      ['allocations','list','List Pending Allocations','Ability to view pending shortage allocations',13],
      ['allocations','details','View Allocation Details','Ability to see per‑cocktail details',14],
      ['allocations','resolve','Resolve Pending Allocations','Ability to resolve shortages',15],
      ['pos','sale','Record Sale','Ability to record a sale (POS)',16],
      ['settings','manage','Manage Settings','Ability to modify restaurant settings',17],
      ['staff','view','View Staff','Ability to view staff members',18],
      ['staff','create','Create Staff','Ability to create new staff accounts',19],
      ['staff','edit','Edit Staff','Ability to edit staff details',20],
      ['audit','view','View Activity Log','Ability to view the activity log',21],
      ['inventory','reverse','Reverse Stock Adjustment','Ability to reverse a recorded stock adjustment',22],
      ['reports','view','View Reports','Ability to view sales and stock reports',23],
      ['intake','view','View Purchases','Ability to see the purchase register',24],
      ['intake','create','Add Purchase','Ability to record a purchase',25],
      ['intake','edit','Edit or Cancel Purchase','Ability to edit or cancel a purchase',26],
      ['sales','view','View Sales','Ability to see sales records and imports',27],
      ['recipes','batch','Make batch','Ability to make and reverse house-made prep batches',28]
    ];
    for (const def of seedDefinitions) {
      await tx(
        `INSERT INTO permission_definitions (module, permission, label, description, sort_order)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (module, permission) DO NOTHING`,
        def
      );
    }

    // --- Role Permissions (per restaurant, per role) ---
    await tx(`
      CREATE TABLE IF NOT EXISTS role_permissions (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        restaurant_id UUID REFERENCES restaurants(id) ON DELETE CASCADE,
        role TEXT NOT NULL CHECK (role IN ('manager','staff')),
        module TEXT NOT NULL,
        permission TEXT NOT NULL,
        allowed BOOLEAN NOT NULL DEFAULT false,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW(),
        UNIQUE(restaurant_id, role, module, permission)
      );
    `);

    // Seed default permissions for each restaurant
    const restaurants = await tx(`SELECT id FROM restaurants`);
    for (const rest of restaurants.rows) {
      const restId = rest.id;
      // audit.view starts out with whoever may already manage settings.
      for (const roleName of ['manager', 'staff']) {
        await tx(
          `INSERT INTO role_permissions (restaurant_id, role, module, permission, allowed)
           VALUES ($1, $2, 'audit', 'view',
             COALESCE((SELECT allowed FROM role_permissions
                       WHERE restaurant_id = $1 AND role = $2 AND module = 'settings' AND permission = 'manage'), $2 = 'manager'))
           ON CONFLICT (restaurant_id, role, module, permission) DO NOTHING`,
          [restId, roleName]
        );
      }
      // Manager → all true
      const defs = await tx(`SELECT module, permission FROM permission_definitions`);
      for (const d of defs.rows) {
        await tx(
          `INSERT INTO role_permissions (restaurant_id, role, module, permission, allowed)
           VALUES ($1, 'manager', $2, $3, true)
           ON CONFLICT (restaurant_id, role, module, permission) DO NOTHING`,
          [restId, d.module, d.permission]
        );
      }
      // Staff → current production defaults
      const staffDefaults = {
        inventory:   ['view','save'],
        recipes:     ['view'],
        allocations: ['list','details','resolve'],
        pos:         ['sale']
      };
      for (const module of Object.keys(staffDefaults)) {
        for (const perm of staffDefaults[module]) {
          await tx(
            `INSERT INTO role_permissions (restaurant_id, role, module, permission, allowed)
             VALUES ($1, 'staff', $2, $3, true)
             ON CONFLICT (restaurant_id, role, module, permission) DO NOTHING`,
            [restId, module, perm]
          );
        }
      }
      // Ensure all other permissions for staff are explicitly false
      for (const d of defs.rows) {
        if (!staffDefaults[d.module] || !staffDefaults[d.module].includes(d.permission)) {
          await tx(
            `INSERT INTO role_permissions (restaurant_id, role, module, permission, allowed)
             VALUES ($1, 'staff', $2, $3, false)
             ON CONFLICT (restaurant_id, role, module, permission) DO NOTHING`,
            [restId, d.module, d.permission]
          );
        }
      }
    }

    // --- Custom roles (additive) ---
    await tx(`
      CREATE TABLE IF NOT EXISTS roles (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        restaurant_id UUID NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        description TEXT,
        is_system BOOLEAN NOT NULL DEFAULT FALSE,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      );
    `);
    await tx(`CREATE UNIQUE INDEX IF NOT EXISTS roles_restaurant_name_uq ON roles (restaurant_id, lower(name))`);
    await tx(`ALTER TABLE users ADD COLUMN IF NOT EXISTS role_id UUID REFERENCES roles(id)`);
    await tx(`ALTER TABLE role_permissions ADD COLUMN IF NOT EXISTS role_id UUID REFERENCES roles(id)`);
    await tx(`ALTER TABLE role_permissions DROP CONSTRAINT IF EXISTS role_permissions_role_check`);
    await tx(`ALTER TABLE role_permissions ALTER COLUMN role DROP NOT NULL`);
    await tx(`CREATE UNIQUE INDEX IF NOT EXISTS role_permissions_roleid_uq ON role_permissions (role_id, module, permission) WHERE role_id IS NOT NULL`);
    await tx(`CREATE INDEX IF NOT EXISTS users_role_id_idx ON users (role_id)`);
    await tx(`ALTER TABLE users ADD COLUMN IF NOT EXISTS is_deleted BOOLEAN NOT NULL DEFAULT FALSE`);
    await tx(`ALTER TABLE users ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ`);

    for (const rest of restaurants.rows) {
      const restId = rest.id;
      await tx(
        `INSERT INTO roles (restaurant_id, name, is_system) VALUES ($1, 'Manager', TRUE)
         ON CONFLICT (restaurant_id, lower(name)) DO NOTHING`, [restId]);
      await tx(
        `INSERT INTO roles (restaurant_id, name, is_system) VALUES ($1, 'Staff', FALSE)
         ON CONFLICT (restaurant_id, lower(name)) DO NOTHING`, [restId]);
      // Copy the legacy staff matrix to the Staff role (only rows not yet copied)
      await tx(
        `INSERT INTO role_permissions (restaurant_id, role, role_id, module, permission, allowed)
         SELECT rp.restaurant_id, NULL, r.id, rp.module, rp.permission, rp.allowed
         FROM role_permissions rp
         JOIN roles r ON r.restaurant_id = rp.restaurant_id AND lower(r.name) = 'staff'
         WHERE rp.restaurant_id = $1 AND rp.role = 'staff' AND rp.role_id IS NULL
         ON CONFLICT (role_id, module, permission) WHERE role_id IS NOT NULL DO NOTHING`, [restId]);
      // Page-level permissions: Staff could not reach these before (settings.manage), so OFF.
      await tx(
        `INSERT INTO role_permissions (restaurant_id, role, role_id, module, permission, allowed)
         SELECT $1, NULL, r.id, d.module, d.permission, FALSE
         FROM roles r, (VALUES ('intake','view'),('intake','create'),('intake','edit'),('sales','view'),('recipes','batch')) AS d(module, permission)
         WHERE r.restaurant_id = $1 AND lower(r.name) = 'staff' AND r.is_system = FALSE
         ON CONFLICT (role_id, module, permission) WHERE role_id IS NOT NULL DO NOTHING`, [restId]);
      await tx(
        `UPDATE users u SET role_id = r.id
         FROM roles r
         WHERE u.restaurant_id = $1 AND u.role_id IS NULL AND r.restaurant_id = u.restaurant_id
           AND lower(r.name) = CASE WHEN u.role = 'manager' THEN 'manager' ELSE 'staff' END`, [restId]);
    }

        // =================================================================
    // Sales Imports (header table) - created here, ahead of its own
    // "Sales Import tables" section further down, because pos_sales and
    // sales_import_effects below reference sales_imports(id) and must
    // not run before the table they reference exists. Moved up, not
    // duplicated: the CREATE TABLE further down was removed.
    // =================================================================
    await tx(`
      CREATE TABLE IF NOT EXISTS sales_imports (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        restaurant_id UUID NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
        imported_by UUID REFERENCES users(id),
        source TEXT NOT NULL DEFAULT 'flatpay',
        period_start TIMESTAMPTZ,
        period_end TIMESTAMPTZ,
        file_hash TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        UNIQUE(restaurant_id, file_hash)
      );
    `);
    // Duplicate detection looks at ACTIVE imports only, so the same file can be
    // re-imported after a cancel: file_hash is no longer unique.
    await tx(`ALTER TABLE sales_imports DROP CONSTRAINT IF EXISTS sales_imports_restaurant_id_file_hash_key;`);
    await tx(`CREATE INDEX IF NOT EXISTS idx_sales_imports_file_hash ON sales_imports (restaurant_id, file_hash);`);
    await tx(`ALTER TABLE sales_imports ADD COLUMN IF NOT EXISTS content_fingerprint TEXT;`);

        // =================================================================
    // POS Sales table (aggregate sales summaries)
    // =================================================================
    await tx(`
      CREATE TABLE IF NOT EXISTS pos_sales (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        restaurant_id UUID REFERENCES restaurants(id) ON DELETE CASCADE,
        provider TEXT,
        product_name TEXT NOT NULL,
        quantity NUMERIC NOT NULL DEFAULT 1,
        sold_at TIMESTAMPTZ NOT NULL,
        external_sale_id TEXT,
        created_at TIMESTAMPTZ DEFAULT NOW()
      );
    `);
    await tx(`CREATE INDEX IF NOT EXISTS idx_pos_sales_restaurant ON pos_sales(restaurant_id);`);
    await tx(`CREATE INDEX IF NOT EXISTS idx_pos_sales_sold_at ON pos_sales(sold_at);`);
    await tx(`ALTER TABLE pos_sales ADD COLUMN IF NOT EXISTS unit TEXT;`);
    await tx(`ALTER TABLE pos_sales ADD COLUMN IF NOT EXISTS sales_import_id UUID REFERENCES sales_imports(id) ON DELETE SET NULL;`);

    await tx(`ALTER TABLE sales_imports ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'active';`);
    // Sales dates (date only, no time): the period a report covers.
    await tx(`ALTER TABLE sales_imports ADD COLUMN IF NOT EXISTS sales_date_from DATE;`);
    await tx(`ALTER TABLE sales_imports ADD COLUMN IF NOT EXISTS sales_date_to DATE;`);
    await tx(`ALTER TABLE pos_sales ADD COLUMN IF NOT EXISTS sales_date DATE;`);
    await tx(`UPDATE sales_imports SET sales_date_from = (created_at AT TIME ZONE 'UTC')::date, sales_date_to = (created_at AT TIME ZONE 'UTC')::date WHERE sales_date_from IS NULL;`);
    await tx(`UPDATE pos_sales SET sales_date = (sold_at AT TIME ZONE 'UTC')::date WHERE sales_date IS NULL AND sold_at IS NOT NULL;`);
    await tx(`CREATE INDEX IF NOT EXISTS idx_pos_sales_sales_date ON pos_sales(sales_date);`);
    await tx(`CREATE INDEX IF NOT EXISTS idx_pos_sales_restaurant_date ON pos_sales(restaurant_id, sales_date);`);
    await tx(`ALTER TABLE logs ADD COLUMN IF NOT EXISTS meta JSONB;`);
    await tx(`CREATE INDEX IF NOT EXISTS idx_sales_imports_period ON sales_imports(restaurant_id, status, sales_date_from, sales_date_to);`);
    await tx(`CREATE INDEX IF NOT EXISTS idx_items_restaurant_lname ON items(restaurant_id, lower(name));`);
    await tx(`CREATE INDEX IF NOT EXISTS idx_recipes_restaurant_lname ON recipes(restaurant_id, lower(name));`);
    // A brand-new database reaches the statements below before the full definitions further down, so the two tables they alter are
    // created here first (same columns; the later CREATE TABLE IF NOT EXISTS is then a no-op). Existing databases are unaffected.
    await tx(`CREATE TABLE IF NOT EXISTS inventory_adjustments (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        restaurant_id UUID REFERENCES restaurants(id) ON DELETE CASCADE,
        user_id UUID REFERENCES users(id),
        created_at TIMESTAMPTZ DEFAULT NOW()
      );`);
    await tx(`CREATE TABLE IF NOT EXISTS inventory_adjustment_reasons (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        value TEXT NOT NULL,
        display_name TEXT NOT NULL,
        sort_order INTEGER DEFAULT 0,
        enabled BOOLEAN NOT NULL DEFAULT TRUE,
        direction TEXT,
        UNIQUE(value)
      );`);
    // Waiting sales: lines not set up yet are kept with no stock effect.
    await tx(`ALTER TABLE inventory_adjustments ADD COLUMN IF NOT EXISTS reversed_at TIMESTAMPTZ;`);
    await tx(`CREATE INDEX IF NOT EXISTS idx_inventory_adjustments_restaurant_created ON inventory_adjustments(restaurant_id, created_at DESC);`);
    await tx(`ALTER TABLE inventory_adjustments ADD COLUMN IF NOT EXISTS reversed_by UUID;`);
    await tx(`ALTER TABLE inventory_adjustments ADD COLUMN IF NOT EXISTS reversal_note TEXT;`);
    await tx(`ALTER TABLE inventory_adjustments ADD COLUMN IF NOT EXISTS reversal_of UUID REFERENCES inventory_adjustments(id);`);
    await tx(`ALTER TABLE inventory_adjustment_reasons ADD COLUMN IF NOT EXISTS is_system BOOLEAN DEFAULT FALSE;`);
    // System reason used only by the reverse endpoint: direction 'both' keeps it
    // out of the increase/decrease dropdowns and out of normal validation.
    await tx(`INSERT INTO inventory_adjustment_reasons (value, display_name, direction, sort_order, enabled, is_system)
              VALUES ('reversal', 'Reversal', 'both', 99, TRUE, TRUE) ON CONFLICT (value) DO NOTHING;`);

    // --- House-made preps ---
    await tx(`ALTER TABLE recipes ADD COLUMN IF NOT EXISTS kind TEXT NOT NULL DEFAULT 'drink'`);
    await tx(`ALTER TABLE recipes DROP CONSTRAINT IF EXISTS recipes_kind_check`);
    await tx(`ALTER TABLE recipes ADD CONSTRAINT recipes_kind_check CHECK (kind IN ('drink','prep'))`);
    await tx(`ALTER TABLE recipes ADD COLUMN IF NOT EXISTS yield_amount NUMERIC`);
    await tx(`ALTER TABLE recipes ADD COLUMN IF NOT EXISTS yield_unit TEXT`);
    await tx(`ALTER TABLE items ADD COLUMN IF NOT EXISTS prep_recipe_id UUID REFERENCES recipes(id)`);
    await tx(`CREATE UNIQUE INDEX IF NOT EXISTS items_prep_recipe_uq ON items(prep_recipe_id) WHERE prep_recipe_id IS NOT NULL`);
    await tx(`
      CREATE TABLE IF NOT EXISTS prep_batches (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        restaurant_id UUID NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
        recipe_id UUID NOT NULL REFERENCES recipes(id),
        batches NUMERIC NOT NULL,
        made_amount NUMERIC NOT NULL,
        made_unit TEXT NOT NULL,
        user_id UUID REFERENCES users(id),
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        reversed_at TIMESTAMPTZ,
        reversed_by UUID REFERENCES users(id)
      );
    `);
    await tx(`CREATE INDEX IF NOT EXISTS idx_prep_batches_recipe ON prep_batches(recipe_id, created_at DESC)`);
    await tx(`ALTER TABLE inventory_adjustments ADD COLUMN IF NOT EXISTS prep_batch_id UUID REFERENCES prep_batches(id)`);
    await tx(`INSERT INTO inventory_adjustment_reasons (value, display_name, direction, sort_order, enabled, is_system)
              VALUES ('batch', 'House-made batch', 'both', 98, TRUE, TRUE) ON CONFLICT (value) DO NOTHING;`);
    await tx(`ALTER TABLE pos_sales ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'applied';`)
    await tx(`ALTER TABLE pos_sales ADD COLUMN IF NOT EXISTS waiting_reason TEXT;`);
    await tx(`ALTER TABLE pos_sales ADD COLUMN IF NOT EXISTS stock_applied_at TIMESTAMPTZ;`);
    await tx(`ALTER TABLE pos_sales ADD COLUMN IF NOT EXISTS resolved_by UUID;`);
    await tx(`CREATE INDEX IF NOT EXISTS idx_pos_sales_status ON pos_sales(restaurant_id, status);`);
    await tx(`ALTER TABLE sales_imports ADD COLUMN IF NOT EXISTS cancelled_at TIMESTAMPTZ;`);
    await tx(`ALTER TABLE sales_imports ADD COLUMN IF NOT EXISTS cancelled_by UUID REFERENCES users(id);`);

    await tx(`
      CREATE TABLE IF NOT EXISTS sales_import_effects (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        import_id UUID NOT NULL REFERENCES sales_imports(id) ON DELETE CASCADE,
        item_id UUID NOT NULL REFERENCES items(id),
        stock_reduction NUMERIC NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW()
      );
    `);
    await tx(`CREATE INDEX IF NOT EXISTS idx_sales_import_effects_import ON sales_import_effects(import_id);`);

        // =================================================================
    // Inventory Adjustments (header + detail)
    // =================================================================
    await tx(`
      CREATE TABLE IF NOT EXISTS inventory_adjustments (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        restaurant_id UUID REFERENCES restaurants(id) ON DELETE CASCADE,
        user_id UUID REFERENCES users(id),
        created_at TIMESTAMPTZ DEFAULT NOW()
      );
    `);
    await tx(`CREATE INDEX IF NOT EXISTS idx_inv_adj_restaurant ON inventory_adjustments(restaurant_id);`);

    await tx(`
      CREATE TABLE IF NOT EXISTS inventory_adjustment_items (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        adjustment_id UUID REFERENCES inventory_adjustments(id) ON DELETE CASCADE,
        item_id UUID REFERENCES items(id) ON DELETE CASCADE,
        old_quantity DECIMAL(10,2) NOT NULL,
        new_quantity DECIMAL(10,2) NOT NULL,
        difference DECIMAL(10,2) NOT NULL,
        reason TEXT NOT NULL,
        note TEXT
      );
    `);
    await tx(`CREATE INDEX IF NOT EXISTS idx_inv_adj_items_adjustment ON inventory_adjustment_items(adjustment_id);`);

    // =================================================================
    // Stock Intakes (header + detail)
    // =================================================================
    await tx(`
      CREATE TABLE IF NOT EXISTS stock_intakes (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        restaurant_id UUID REFERENCES restaurants(id) ON DELETE CASCADE,
        user_id UUID REFERENCES users(id),
        intake_type TEXT NOT NULL DEFAULT 'purchase',
        purchase_date DATE,
        status TEXT NOT NULL DEFAULT 'active',
        cancelled_at TIMESTAMPTZ,
        cancelled_by UUID REFERENCES users(id),
        created_at TIMESTAMPTZ DEFAULT NOW()
      );
    `);
    await tx(`ALTER TABLE stock_intakes ADD COLUMN IF NOT EXISTS purchase_date DATE;`);
    await tx(`ALTER TABLE stock_intakes ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'active';`);
    await tx(`ALTER TABLE stock_intakes ADD COLUMN IF NOT EXISTS cancelled_at TIMESTAMPTZ;`);
    await tx(`ALTER TABLE stock_intakes ADD COLUMN IF NOT EXISTS cancelled_by UUID REFERENCES users(id);`);
    await tx(`CREATE INDEX IF NOT EXISTS idx_stock_intakes_restaurant ON stock_intakes(restaurant_id);`);
    // Period browsing of the purchase register groups by purchase day (or entry day, UTC).
    await tx(`CREATE INDEX IF NOT EXISTS idx_stock_intakes_restaurant_day ON stock_intakes(restaurant_id, (COALESCE(purchase_date, (created_at AT TIME ZONE 'UTC')::date)));`);

    await tx(`
      CREATE TABLE IF NOT EXISTS stock_intake_items (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        intake_id UUID REFERENCES stock_intakes(id) ON DELETE CASCADE,
        item_id UUID REFERENCES items(id) ON DELETE CASCADE,
        quantity_added DECIMAL(10,2) NOT NULL
      );
    `);
    await tx(`CREATE INDEX IF NOT EXISTS idx_stock_intake_items_intake ON stock_intake_items(intake_id);`);


        // =================================================================
    // Configuration tables – inventory units & adjustment reasons
    // =================================================================
    await tx(`
      CREATE TABLE IF NOT EXISTS inventory_units (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        value TEXT NOT NULL,
        display_name TEXT NOT NULL,
        sort_order INTEGER DEFAULT 0,
        enabled BOOLEAN NOT NULL DEFAULT TRUE,
        UNIQUE(value)
      );
    `);
    await tx(`
      INSERT INTO inventory_units (value, display_name, sort_order)
      VALUES
        ('ml', 'ml', 1),
        ('cl', 'cl', 2),
        ('L', 'L', 3),
        ('pcs', 'pcs', 4),
        ('slice', 'slice', 5),
        ('wedge', 'wedge', 6),
        ('dash', 'dash', 7),
        ('drop', 'drop', 8),
        ('sprig', 'sprig', 9),
        ('leaf', 'leaf', 10),
        ('pinch', 'pinch', 11)
      ON CONFLICT (value) DO NOTHING;
    `);

    await tx(`
      CREATE TABLE IF NOT EXISTS inventory_adjustment_reasons (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        value TEXT NOT NULL,
        display_name TEXT NOT NULL,
        sort_order INTEGER DEFAULT 0,
        enabled BOOLEAN NOT NULL DEFAULT TRUE,
        UNIQUE(value)
      );
    `);
    await tx(`
      INSERT INTO inventory_adjustment_reasons (value, display_name, sort_order)
      VALUES
        ('Broken', 'Broken', 1),
        ('Spillage', 'Spillage', 2),
        ('Staff Consumption', 'Staff Consumption', 3),
        ('Expired', 'Expired', 4),
        ('Inventory Count Correction', 'Inventory Count Correction', 5),
        ('Other', 'Other', 6)
      ON CONFLICT (value) DO NOTHING;
    `);

        // =================================================================
    // Sales Import tables (CSV import + product mappings) - sales_imports
    // itself is created earlier (see "Sales Imports (header table)" above),
    // ahead of pos_sales/sales_import_effects which reference it.
    // =================================================================
    await tx(`
      CREATE TABLE IF NOT EXISTS sales_import_items (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        import_id UUID NOT NULL REFERENCES sales_imports(id) ON DELETE CASCADE,
        item_id UUID NOT NULL REFERENCES items(id),
        source_product_name TEXT NOT NULL,
        quantity_sold DECIMAL(10,2) NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);

    await tx(`
      CREATE TABLE IF NOT EXISTS sales_product_mappings (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        restaurant_id UUID NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
        source TEXT NOT NULL DEFAULT 'flatpay',
        source_product_name TEXT NOT NULL,
        item_id UUID REFERENCES items(id),
        recipe_id UUID REFERENCES recipes(id),
        unit TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        UNIQUE(restaurant_id, source, source_product_name)
      );
    `);

    await tx(`ALTER TABLE restaurants ADD COLUMN IF NOT EXISTS timezone TEXT;`);

    // =================================================================
    // Platform admin (additive; dormant unless PLATFORM_ADMIN_ENABLED=true)
    // =================================================================
    await tx(`ALTER TABLE restaurants ADD COLUMN IF NOT EXISTS country TEXT;`);
    await tx(`ALTER TABLE restaurants ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'active';`);
    await tx(`ALTER TABLE restaurants ADD COLUMN IF NOT EXISTS internal_note TEXT;`);
    await tx(`ALTER TABLE restaurants ADD COLUMN IF NOT EXISTS currency TEXT;`);
    await tx(`ALTER TABLE restaurants ADD COLUMN IF NOT EXISTS pos_type TEXT;`);
    await tx(`
      CREATE TABLE IF NOT EXISTS platform_admins (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        username TEXT NOT NULL,
        password_hash TEXT NOT NULL,
        role TEXT NOT NULL DEFAULT 'super_admin',
        disabled BOOLEAN NOT NULL DEFAULT FALSE,
        failed_logins INTEGER NOT NULL DEFAULT 0,
        first_failed_at TIMESTAMPTZ,
        locked_until TIMESTAMPTZ,
        last_login_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);
    await tx(`CREATE UNIQUE INDEX IF NOT EXISTS platform_admins_username_uq ON platform_admins (lower(username));`);
    // Two-factor (TOTP) for platform admins - additive. The secret is stored ENCRYPTED (key from PLATFORM_2FA_KEY); recovery codes are stored hashed.
    await tx(`ALTER TABLE platform_admins ADD COLUMN IF NOT EXISTS totp_secret_enc TEXT;`);
    await tx(`ALTER TABLE platform_admins ADD COLUMN IF NOT EXISTS totp_enabled BOOLEAN NOT NULL DEFAULT FALSE;`);
    await tx(`ALTER TABLE platform_admins ADD COLUMN IF NOT EXISTS totp_last_step BIGINT;`);
    await tx(`ALTER TABLE platform_admins ADD COLUMN IF NOT EXISTS totp_enabled_at TIMESTAMPTZ;`);
    await tx(`
      CREATE TABLE IF NOT EXISTS platform_recovery_codes (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        admin_id UUID NOT NULL REFERENCES platform_admins(id) ON DELETE CASCADE,
        code_hash TEXT NOT NULL,
        used_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);
    await tx(`CREATE INDEX IF NOT EXISTS platform_recovery_codes_admin_idx ON platform_recovery_codes (admin_id);`);
    await tx(`
      CREATE TABLE IF NOT EXISTS platform_sessions (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        admin_id UUID NOT NULL REFERENCES platform_admins(id) ON DELETE CASCADE,
        token_hash TEXT NOT NULL UNIQUE,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        last_activity_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        expires_at TIMESTAMPTZ NOT NULL
      );
    `);
    await tx(`
      CREATE TABLE IF NOT EXISTS platform_audit_log (
        id BIGSERIAL PRIMARY KEY,
        admin_id UUID,
        admin_username TEXT,
        action TEXT NOT NULL,
        restaurant_id UUID,
        restaurant_name TEXT,
        details JSONB,
        ip TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);
    await tx(`CREATE INDEX IF NOT EXISTS platform_audit_created_idx ON platform_audit_log (created_at DESC);`);
    // ---- Platform finance (the platform owner's OWN billing; never restaurant sales). Money is integer cents; v1 = EUR.
    await tx(`ALTER TABLE restaurants ADD COLUMN IF NOT EXISTS monthly_fee_cents INTEGER;`);
    await tx(`ALTER TABLE restaurants ADD COLUMN IF NOT EXISTS billing_start_date DATE;`);
    await tx(`CREATE TABLE IF NOT EXISTS platform_invoice_seq (year INTEGER PRIMARY KEY, last_no INTEGER NOT NULL DEFAULT 0);`);
    await tx(`
      CREATE TABLE IF NOT EXISTS platform_invoices (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        restaurant_id UUID NOT NULL REFERENCES restaurants(id),
        period TEXT NOT NULL CHECK (period ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
        invoice_no TEXT NOT NULL UNIQUE,
        currency TEXT NOT NULL DEFAULT 'EUR',
        amount_cents INTEGER NOT NULL CHECK (amount_cents >= 0),
        status TEXT NOT NULL DEFAULT 'issued' CHECK (status IN ('issued','paid','void')),
        issued_on DATE NOT NULL,
        due_on DATE NOT NULL,
        paid_on DATE,
        note TEXT,
        created_by UUID REFERENCES platform_admins(id) ON DELETE SET NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);
    // Deleting a restaurant keeps its billing history: the name is stored as plain text and the link is released (restaurant_deletion).
    await tx(`ALTER TABLE users ADD COLUMN IF NOT EXISTS last_login_at TIMESTAMPTZ;`);   // inactivity flag (timestamps only)
    await tx(`ALTER TABLE platform_invoices ADD COLUMN IF NOT EXISTS restaurant_name TEXT;`);
    await tx(`ALTER TABLE platform_invoices ALTER COLUMN restaurant_id DROP NOT NULL;`);
    await tx(`CREATE UNIQUE INDEX IF NOT EXISTS platform_invoices_period_uq ON platform_invoices (restaurant_id, period) WHERE status <> 'void';`);
    await tx(`CREATE INDEX IF NOT EXISTS platform_invoices_status_idx ON platform_invoices (status, due_on);`);
    await tx(`
      CREATE TABLE IF NOT EXISTS platform_expenses (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        spent_on DATE NOT NULL,
        category TEXT NOT NULL CHECK (category IN ('hosting','database','domain','tools','other')),
        description TEXT NOT NULL DEFAULT '',
        currency TEXT NOT NULL DEFAULT 'EUR',
        amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
        recurring TEXT NOT NULL DEFAULT 'none' CHECK (recurring IN ('none','monthly','quarterly','yearly')),
        end_on DATE,
        created_by UUID REFERENCES platform_admins(id) ON DELETE SET NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);
    // Wider recurrence choices for expenses: replace the old CHECK (none/monthly) by a wider one. No row is touched.
    await tx(`DO $$ BEGIN
      IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'platform_expenses_recurring_check' AND pg_get_constraintdef(oid) NOT LIKE '%yearly%') THEN
        ALTER TABLE platform_expenses DROP CONSTRAINT platform_expenses_recurring_check;
        ALTER TABLE platform_expenses ADD CONSTRAINT platform_expenses_recurring_check CHECK (recurring IN ('none','monthly','quarterly','yearly'));
      END IF; END $$;`);
    // Invitations for new platform admins. Only the sha256 of the 32-byte token is stored; the raw token is shown once.
    await tx(`
      CREATE TABLE IF NOT EXISTS platform_admin_invites (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        token_hash TEXT NOT NULL UNIQUE,
        username TEXT NOT NULL,
        role TEXT NOT NULL,
        created_by UUID REFERENCES platform_admins(id) ON DELETE SET NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        expires_at TIMESTAMPTZ NOT NULL,
        used_at TIMESTAMPTZ,
        revoked_at TIMESTAMPTZ
      );
    `);
    await tx(`CREATE INDEX IF NOT EXISTS platform_admin_invites_user_idx ON platform_admin_invites (lower(username));`);
    await tx(`
      CREATE TABLE IF NOT EXISTS country_presets (
        code TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        timezone TEXT NOT NULL,
        currency TEXT,
        date_format TEXT NOT NULL DEFAULT 'auto',
        vat_rates JSONB NOT NULL DEFAULT '[]'::jsonb,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);
    // Finland is seeded WITHOUT VAT values (filled in from the admin UI).
    await tx(`INSERT INTO country_presets (code, name, timezone, currency, date_format) VALUES ('FI', 'Finland', 'Europe/Helsinki', 'EUR', 'dmy') ON CONFLICT (code) DO NOTHING;`);
    // Every ISO 3166 country (migration "countries_international"): name, default zone and currency from the reviewed data file.
    // ON CONFLICT DO NOTHING: Finland and any country an admin already edited stay exactly as they are. VAT rates stay empty:
    // owners enter their own tax rates in Settings.
    {
      const countries = require('./src/data/countries').list;
      await tx(`INSERT INTO country_presets (code, name, timezone, currency, date_format)
                SELECT c->>'code', c->>'name', c->>'timezone', c->>'currency', 'auto' FROM jsonb_array_elements($1::jsonb) AS c ON CONFLICT (code) DO NOTHING`, [JSON.stringify(countries)]);
    }
    await tx(`ALTER TABLE users ADD COLUMN IF NOT EXISTS must_change_pin BOOLEAN NOT NULL DEFAULT FALSE;`);

    // ---- Platform error log (5xx only; filled by src/platform/errors.js, purged after 30 days)
    await tx(`
      CREATE TABLE IF NOT EXISTS platform_errors (
        id BIGSERIAL PRIMARY KEY,
        restaurant_id UUID REFERENCES restaurants(id) ON DELETE SET NULL,
        route TEXT NOT NULL,
        method TEXT NOT NULL,
        status INT NOT NULL,
        message TEXT,
        stack TEXT,
        fingerprint TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);
    await tx(`CREATE INDEX IF NOT EXISTS platform_errors_created_idx ON platform_errors (created_at DESC);`);
    await tx(`CREATE INDEX IF NOT EXISTS platform_errors_restaurant_idx ON platform_errors (restaurant_id, created_at DESC);`);
    await tx(`CREATE INDEX IF NOT EXISTS platform_errors_fp_idx ON platform_errors (fingerprint, created_at DESC);`);

    // ---- Communication: support tickets, messages, announcements (used only when the platform feature is on)
    await tx(`
      CREATE TABLE IF NOT EXISTS support_tickets (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        restaurant_id UUID NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
        created_by UUID REFERENCES users(id) ON DELETE SET NULL,
        type TEXT NOT NULL DEFAULT 'question' CHECK (type IN ('feedback','problem','question')),
        subject TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','in_progress','waiting','resolved','closed')),
        department TEXT NOT NULL DEFAULT 'general' CHECK (department IN ('technical','finance','general')),
        priority TEXT NOT NULL DEFAULT 'normal' CHECK (priority IN ('low','normal','high','urgent')),
        assigned_admin_id UUID REFERENCES platform_admins(id) ON DELETE SET NULL,
        context JSONB,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        last_message_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        last_restaurant_message_at TIMESTAMPTZ,
        last_admin_message_at TIMESTAMPTZ,
        restaurant_last_read_at TIMESTAMPTZ,
        admin_last_read_at TIMESTAMPTZ
      );
    `);
    await tx(`CREATE INDEX IF NOT EXISTS support_tickets_restaurant_idx ON support_tickets (restaurant_id, last_message_at DESC);`);
    await tx(`CREATE INDEX IF NOT EXISTS support_tickets_status_idx ON support_tickets (status, last_message_at DESC);`);
    // More request topics (Account or login, Billing, Export). Loosens the old CHECK; existing rows stay valid.
    await tx(`ALTER TABLE support_tickets DROP CONSTRAINT IF EXISTS support_tickets_type_check;`);
    await tx(`ALTER TABLE support_tickets ADD CONSTRAINT support_tickets_type_check CHECK (type IN ('feedback','problem','question','account','billing','export'));`);
    await tx(`
      CREATE TABLE IF NOT EXISTS support_messages (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        ticket_id UUID NOT NULL REFERENCES support_tickets(id) ON DELETE CASCADE,
        sender_kind TEXT NOT NULL CHECK (sender_kind IN ('restaurant','admin','internal_note')),
        sender_user_id UUID,
        sender_admin_id UUID,
        body TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);
    await tx(`CREATE INDEX IF NOT EXISTS support_messages_ticket_idx ON support_messages (ticket_id, created_at);`);
    await tx(`
      CREATE TABLE IF NOT EXISTS platform_announcements (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        message TEXT NOT NULL,
        level TEXT NOT NULL DEFAULT 'info' CHECK (level IN ('info','warning')),
        starts_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        ends_at TIMESTAMPTZ,
        active BOOLEAN NOT NULL DEFAULT TRUE,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        created_by UUID
      );
    `);
    // New permission "support.use" (Help and feedback). Its definition is only enabled (visible, and counted for the system
    // Manager role) while the platform feature is on; with the flag off it stays hidden exactly as if it did not exist.
    const platformOn = process.env.PLATFORM_ADMIN_ENABLED === 'true';
    await tx(`INSERT INTO permission_definitions (module, permission, label, description, sort_order, enabled)
              VALUES ('support', 'use', 'Help and feedback', 'Ability to contact support and read replies', 29, $1) ON CONFLICT (module, permission) DO NOTHING;`, [platformOn]);
    await tx(`ALTER TABLE sales_product_mappings ADD COLUMN IF NOT EXISTS recipe_id UUID REFERENCES recipes(id);`);
    await tx(`ALTER TABLE sales_product_mappings ADD COLUMN IF NOT EXISTS unit TEXT;`);
    await tx(`ALTER TABLE sales_product_mappings ALTER COLUMN item_id DROP NOT NULL;`);

    // Per-POS-product serving override (explicit "Save as default for this
    // product" from the Sales screen). Distinct from items.serving_name /
    // sales_volume / sales_volume_unit, which is the item's own permanent
    // default - this is a per-mapping override that takes precedence over
    // it. Additive and nullable; existing mapping rows are unaffected.
    await tx(`ALTER TABLE sales_product_mappings ADD COLUMN IF NOT EXISTS serving_name TEXT;`);
    await tx(`ALTER TABLE sales_product_mappings ADD COLUMN IF NOT EXISTS sales_volume DECIMAL(10,2);`);
    await tx(`ALTER TABLE sales_product_mappings ADD COLUMN IF NOT EXISTS sales_volume_unit TEXT;`);

    // "Sales report names (Flatpay)" - Edit Item's own per-name rows,
    // distinguished from the pre-existing mapping rows above (which rely
    // on the Sales screen's manual Unit column + the item's own Default
    // Serving Size, unchanged). Only rows with is_sales_name = TRUE use
    // sales_volume/sales_volume_unit above as a per-name override; every
    // existing row defaults to FALSE and keeps its old behaviour exactly.
    await tx(`ALTER TABLE sales_product_mappings ADD COLUMN IF NOT EXISTS is_sales_name BOOLEAN NOT NULL DEFAULT FALSE;`);

    // --- Frozen history: what an APPLIED sales line was applied to, stored on the line itself,
    // so renaming an item or changing its sales names never changes old lines.
    const NORM_SQL = (col) => `lower(regexp_replace(regexp_replace(btrim(${col}), '\\s+', ' ', 'g'), '(\\d)\\s+(cl|ml|dl|l)\\y', '\\1\\2', 'gi'))`;
    await tx(`ALTER TABLE pos_sales ADD COLUMN IF NOT EXISTS resolved_type TEXT;`);          // 'inventory' | 'recipe'
    await tx(`ALTER TABLE pos_sales ADD COLUMN IF NOT EXISTS resolved_item_id UUID REFERENCES items(id) ON DELETE SET NULL;`);
    await tx(`ALTER TABLE pos_sales ADD COLUMN IF NOT EXISTS resolved_recipe_id UUID REFERENCES recipes(id) ON DELETE SET NULL;`);
    await tx(`ALTER TABLE pos_sales ADD COLUMN IF NOT EXISTS resolved_name TEXT;`);          // name snapshot
    await tx(`ALTER TABLE pos_sales ADD COLUMN IF NOT EXISTS serving_amount NUMERIC;`);      // serving size used
    await tx(`ALTER TABLE pos_sales ADD COLUMN IF NOT EXISTS serving_unit TEXT;`);           // its volume unit (ml/cl/dl/l)
    await tx(`ALTER TABLE pos_sales ADD COLUMN IF NOT EXISTS serving_name TEXT;`);           // serving unit name used

    // --- Serving units (editable per restaurant) and the per-item "Show sales as" setting.
    await tx(`
      CREATE TABLE IF NOT EXISTS serving_units (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        restaurant_id UUID NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        size_amount NUMERIC,
        size_unit TEXT,
        sort_order INTEGER NOT NULL DEFAULT 0,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);
    await tx(`CREATE UNIQUE INDEX IF NOT EXISTS serving_units_name_uq ON serving_units (restaurant_id, lower(name));`);
    await tx(`ALTER TABLE restaurants ADD COLUMN IF NOT EXISTS serving_units_seeded BOOLEAN NOT NULL DEFAULT FALSE;`);
    await tx(`ALTER TABLE items ADD COLUMN IF NOT EXISTS show_sales_as TEXT NOT NULL DEFAULT 'auto';`);
    // Idempotent backfill from what the importer stored: sales_import_items = the item deducted for a
    // line. A recipe line is frozen only when one of the recipe's ingredients was actually deducted by
    // that import (sales_import_effects). Anything else stays as it is.
    await tx(`
      UPDATE pos_sales ps SET resolved_type = 'inventory', resolved_item_id = x.item_id, resolved_name = x.name
      FROM (SELECT DISTINCT ON (sii.import_id, lower(sii.source_product_name))
                   sii.import_id, lower(sii.source_product_name) AS lname, sii.item_id, i.name
            FROM sales_import_items sii JOIN items i ON i.id = sii.item_id
            ORDER BY sii.import_id, lower(sii.source_product_name), sii.created_at) x
      WHERE ps.status = 'applied' AND ps.resolved_type IS NULL AND ps.sales_import_id = x.import_id
        AND lower(ps.product_name) = x.lname`);
    await tx(`
      UPDATE pos_sales ps SET serving_amount = m.sales_volume, serving_unit = m.sales_volume_unit
      FROM sales_product_mappings m
      WHERE ps.resolved_type = 'inventory' AND ps.serving_amount IS NULL
        AND m.restaurant_id = ps.restaurant_id AND m.item_id = ps.resolved_item_id AND m.is_sales_name = TRUE
        AND m.sales_volume IS NOT NULL
        AND ${NORM_SQL('m.source_product_name')} = ${NORM_SQL('ps.product_name')}`);
    await tx(`
      UPDATE pos_sales ps SET resolved_type = 'recipe', resolved_recipe_id = c.rid, resolved_name = c.name
      FROM (SELECT p.id AS psid, r.id AS rid, r.name
            FROM pos_sales p
            JOIN LATERAL (
              SELECT COALESCE(
                (SELECT m.recipe_id FROM sales_product_mappings m WHERE m.restaurant_id = p.restaurant_id AND m.recipe_id IS NOT NULL
                   AND ${NORM_SQL('m.source_product_name')} = ${NORM_SQL('p.product_name')} ORDER BY m.updated_at DESC LIMIT 1),
                (SELECT x.id FROM recipes x WHERE x.restaurant_id = p.restaurant_id AND x.kind = 'drink'
                   AND ${NORM_SQL('x.name')} = ${NORM_SQL('p.product_name')} LIMIT 1)) AS recipe_id) cand ON cand.recipe_id IS NOT NULL
            JOIN recipes r ON r.id = cand.recipe_id
            WHERE p.status = 'applied' AND p.resolved_type IS NULL AND p.sales_import_id IS NOT NULL
              AND EXISTS (SELECT 1 FROM recipe_ingredients ri JOIN sales_import_effects ef ON ef.item_id = ri.inventory_item_id
                          WHERE ri.recipe_id = r.id AND ef.import_id = p.sales_import_id)) c
      WHERE ps.id = c.psid`);

        // =================================================================
    // Product Barcode Cache (restaurant-scoped)
    // =================================================================
    await tx(`
      CREATE TABLE IF NOT EXISTS product_barcodes (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        restaurant_id UUID REFERENCES restaurants(id) ON DELETE CASCADE,
        barcode TEXT NOT NULL,
        product_name TEXT,
        brand TEXT,
        description TEXT,
        category TEXT,
        quantity_value DECIMAL,
        quantity_unit TEXT,
        package_quantity INTEGER,
        package_unit TEXT,
        inventory_item_id UUID REFERENCES items(id),
        provider TEXT,
        provider_product_id TEXT,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      );
    `);
    await tx(`CREATE INDEX IF NOT EXISTS idx_product_barcodes_restaurant ON product_barcodes(restaurant_id, barcode);`);

    // =================================================================
    // Configuration tables – inventory units & adjustment reasons
    // =================================================================
    await tx(`
      CREATE TABLE IF NOT EXISTS inventory_units (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        value TEXT NOT NULL,
        display_name TEXT NOT NULL,
        sort_order INTEGER DEFAULT 0,
        enabled BOOLEAN NOT NULL DEFAULT TRUE,
        UNIQUE(value)
      );
    `);
    await tx(`
      INSERT INTO inventory_units (value, display_name, sort_order)
      VALUES
        ('ml', 'ml', 1), ('cl', 'cl', 2), ('L', 'L', 3), ('pcs', 'pcs', 4),
        ('bottle', 'Bottle', 5), ('can', 'Can', 6), ('case', 'Case', 7),
        ('box', 'Box', 8), ('pack', 'Pack', 9), ('slice', 'slice', 10),
        ('wedge', 'wedge', 11), ('dash', 'dash', 12), ('drop', 'drop', 13),
        ('sprig', 'sprig', 14), ('leaf', 'leaf', 15), ('pinch', 'pinch', 16)
      ON CONFLICT (value) DO UPDATE SET
        display_name = EXCLUDED.display_name, sort_order = EXCLUDED.sort_order, enabled = TRUE;
    `);

    // Add direction column to inventory_adjustment_reasons (if missing)
    await tx(`ALTER TABLE inventory_adjustment_reasons ADD COLUMN IF NOT EXISTS direction TEXT`);

    // Migrate existing reasons
    await tx(`
      UPDATE inventory_adjustment_reasons
      SET direction = CASE
        WHEN value IN ('Broken','Spillage','Staff Consumption','Expired') THEN 'decrease'
        WHEN value IN ('Inventory Count Correction','Other') THEN 'both'
        ELSE 'decrease'
      END
      WHERE direction IS NULL
    `);

    // Remove old generic reasons
    await tx(`DELETE FROM inventory_adjustment_reasons WHERE value IN ('Broken','Spillage','Staff Consumption','Expired','Inventory Count Correction','Other')`);

    // Seed directional reasons
    await tx(`
      INSERT INTO inventory_adjustment_reasons (value, display_name, direction, sort_order, enabled)
      VALUES
        ('purchase', 'Purchase', 'increase', 1, TRUE),
        ('found_stock', 'Found Stock', 'increase', 2, TRUE),
        ('return_to_stock', 'Return to Stock', 'increase', 3, TRUE),
        ('inventory_count_correction_increase', 'Inventory Count Correction', 'increase', 4, TRUE),
        ('other_increase', 'Other', 'increase', 5, TRUE),
        ('staff_consumption', 'Staff Consumption', 'decrease', 1, TRUE),
        ('spillage', 'Spillage', 'decrease', 2, TRUE),
        ('broken', 'Broken', 'decrease', 3, TRUE),
        ('expired', 'Expired', 'decrease', 4, TRUE),
        ('inventory_count_correction_decrease', 'Inventory Count Correction', 'decrease', 5, TRUE),
        ('other_decrease', 'Other', 'decrease', 6, TRUE)
      ON CONFLICT (value) DO UPDATE SET
        display_name = EXCLUDED.display_name, direction = EXCLUDED.direction,
        sort_order = EXCLUDED.sort_order, enabled = TRUE;
    `);

    // =================================================================
    // NEW: Item packages, volume fields, and stock intake extension
    // =================================================================

    // Volume and volume unit on items
    await tx(`ALTER TABLE items ADD COLUMN IF NOT EXISTS volume DECIMAL(10,2)`);
    await tx(`ALTER TABLE items ADD COLUMN IF NOT EXISTS volume_unit TEXT`);

    // Default sales serving size, used when a sales record does not specify a unit.
    await tx(`ALTER TABLE items ADD COLUMN IF NOT EXISTS sales_volume DECIMAL(10,2)`);
    await tx(`ALTER TABLE items ADD COLUMN IF NOT EXISTS sales_volume_unit TEXT`);

    // Human-readable label for the sales_volume/sales_volume_unit pair
    // above (e.g. "glass", "shot"). Metadata only - never read by any
    // stock calculation; additive and nullable, existing rows are
    // unaffected.
    await tx(`ALTER TABLE items ADD COLUMN IF NOT EXISTS serving_name TEXT`);

    // One-time data repair (idempotent, safe to run on every startup): a
    // bug in updateItem's clear-the-field handling called String(null),
    // which in JavaScript produces the literal text "null" rather than an
    // empty string, and saved that as the actual serving_name for any
    // item whose "Serving as" field was cleared and saved. This restores
    // every affected row to a true NULL - the value they should have had
    // all along - across every item and every restaurant, not a specific
    // item. No item is dropped or renamed; this only clears one column
    // back to its intended empty state. See resolveServingName in
    // inventory.js for the actual code fix.
    await tx(`UPDATE items SET serving_name = NULL WHERE serving_name = 'null'`);

    // Item purchase packages
    await tx(`
      CREATE TABLE IF NOT EXISTS item_packages (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        restaurant_id UUID REFERENCES restaurants(id) ON DELETE CASCADE,
        item_id UUID REFERENCES items(id) ON DELETE CASCADE,
        package_unit TEXT NOT NULL,
        units_per_package DECIMAL(10,2) NOT NULL DEFAULT 1,
        enabled BOOLEAN NOT NULL DEFAULT TRUE,
        sort_order INTEGER DEFAULT 0,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW(),
        UNIQUE (restaurant_id, item_id, package_unit)
      );
    `);
    await tx(`CREATE INDEX IF NOT EXISTS idx_item_packages_restaurant_item ON item_packages(restaurant_id, item_id);`);

    // Extend stock_intake_items to preserve package info
    await tx(`ALTER TABLE stock_intake_items ADD COLUMN IF NOT EXISTS package_id UUID REFERENCES item_packages(id)`);
    await tx(`ALTER TABLE stock_intake_items ADD COLUMN IF NOT EXISTS quantity_purchased DECIMAL(10,2)`);
    await tx(`ALTER TABLE stock_intake_items ADD COLUMN IF NOT EXISTS units_per_package_at_time DECIMAL(10,2)`);

    // Backfill legacy direct stock-unit purchase lines where only quantity_added was stored.
    // These rows predate the quantity_purchased and units_per_package_at_time columns.
    await tx(`
      UPDATE stock_intake_items
      SET quantity_purchased = quantity_added,
          units_per_package_at_time = 1
      WHERE quantity_purchased IS NULL
        AND package_id IS NULL
    `);
    // Migrate existing reasons: assign direction based on current value
    await tx(`
      UPDATE inventory_adjustment_reasons
      SET direction = CASE
        WHEN value IN ('Broken','Spillage','Staff Consumption','Expired') THEN 'decrease'
        WHEN value = 'Inventory Count Correction' THEN 'both'   -- will be split later
        WHEN value = 'Other' THEN 'both'
        ELSE 'decrease'
      END
      WHERE direction IS NULL
    `);

    // Remove old generic reasons that we will replace with directional ones
    await tx(`DELETE FROM inventory_adjustment_reasons WHERE value IN ('Broken','Spillage','Staff Consumption','Expired','Inventory Count Correction','Other')`);

    // Seed directional reasons
    await tx(`
      INSERT INTO inventory_adjustment_reasons (value, display_name, direction, sort_order, enabled)
      VALUES
        -- Increase reasons
        ('purchase', 'Purchase', 'increase', 1, TRUE),
        ('found_stock', 'Found Stock', 'increase', 2, TRUE),
        ('return_to_stock', 'Return to Stock', 'increase', 3, TRUE),
        ('inventory_count_correction_increase', 'Inventory Count Correction', 'increase', 4, TRUE),
        ('other_increase', 'Other', 'increase', 5, TRUE),
        -- Decrease reasons
        ('staff_consumption', 'Staff Consumption', 'decrease', 1, TRUE),
        ('spillage', 'Spillage', 'decrease', 2, TRUE),
        ('broken', 'Broken', 'decrease', 3, TRUE),
        ('expired', 'Expired', 'decrease', 4, TRUE),
        ('inventory_count_correction_decrease', 'Inventory Count Correction', 'decrease', 5, TRUE),
        ('other_decrease', 'Other', 'decrease', 6, TRUE)
      ON CONFLICT (value) DO UPDATE SET
        display_name = EXCLUDED.display_name,
        direction = EXCLUDED.direction,
        sort_order = EXCLUDED.sort_order,
        enabled = TRUE;
    `);

    // =================================================================
    // NEW: Recipe Cost feature
    // =================================================================

    // Purchase cost of ONE physical stock unit of this item (the same
    // unit as `items.unit`, e.g. one bottle). Nullable and distinct from
    // 0: NULL means "not configured yet" (shown as a missing-cost state),
    // 0 means a legitimate free/zero-cost item. Never defaulted to 0.
    await tx(`ALTER TABLE items ADD COLUMN IF NOT EXISTS purchase_cost DECIMAL(10,2)`);

    // One-to-one recipe costing record. Only the raw inputs a user can
    // actually edit are persisted here - Ingredient Cost, Other Costs
    // total, Total Cost, Gross Profit, Gross Margin and Customer Price
    // are always derived at read time from recipe_ingredients + items
    // and are never stored. wastage_cost/garnish_cost/other_cost are
    // recipe-specific costing figures, unrelated to the existing free-text
    // recipes.garnish description column. target_margin is stored as a
    // fraction (0.70 = 70%); vat_percent is stored as the actual percent
    // number (14 = 14%), per product decision.
    await tx(`
      CREATE TABLE IF NOT EXISTS recipe_costs (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        recipe_id UUID NOT NULL REFERENCES recipes(id) ON DELETE CASCADE,
        wastage_cost DECIMAL(10,2) NOT NULL DEFAULT 0,
        garnish_cost DECIMAL(10,2) NOT NULL DEFAULT 0,
        other_cost DECIMAL(10,2) NOT NULL DEFAULT 0,
        target_margin DECIMAL(6,4),
        selling_price DECIMAL(10,2),
        vat_percent DECIMAL(6,2) NOT NULL DEFAULT 0,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        UNIQUE (recipe_id)
      );
    `);
    await tx(`CREATE INDEX IF NOT EXISTS idx_recipe_costs_recipe ON recipe_costs(recipe_id);`);

    // Manual cost override for a custom/unlinked recipe ingredient
    // (inventory_item_id IS NULL - a free-text ingredient with no
    // matching item). There is no items row for these, so there is
    // nothing to derive a cost from and nothing to "reuse across
    // recipes" - the cost is inherently specific to this one recipe
    // line, unlike items.purchase_cost. Nullable: NULL means not yet
    // entered (still shown as a missing-cost state), never defaulted to
    // 0. Ignored/not applicable when inventory_item_id is set - that
    // case always costs from the linked item's purchase_cost instead.
    await tx(`ALTER TABLE recipe_ingredients ADD COLUMN IF NOT EXISTS manual_cost DECIMAL(10,2)`);

    // "Opening stock" increase reason - needs no note, for entering a
    // restaurant's first counts. Additive only: does not touch any
    // existing reason row.
    await tx(`
      INSERT INTO inventory_adjustment_reasons (value, display_name, direction, sort_order, enabled)
      VALUES ('opening_stock', 'Opening stock', 'increase', 0, TRUE)
      ON CONFLICT (value) DO NOTHING;
    `);

    // Tax rates are per restaurant, user-created in Settings (no seed
    // rows - no rate is ever hard-coded). A category optionally points
    // at one; items inherit it through their category. Name uniqueness
    // is case-insensitive per restaurant, which Postgres can only
    // express as an expression index, not a table UNIQUE constraint.
    await tx(`
      CREATE TABLE IF NOT EXISTS tax_rates (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        restaurant_id UUID REFERENCES restaurants(id),
        name TEXT NOT NULL,
        percent DECIMAL(6,2) NOT NULL CHECK (percent >= 0 AND percent <= 100),
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
    `);
    await tx(`CREATE INDEX IF NOT EXISTS idx_tax_rates_restaurant ON tax_rates(restaurant_id);`);
    await tx(`CREATE UNIQUE INDEX IF NOT EXISTS idx_tax_rates_unique_name ON tax_rates (restaurant_id, LOWER(name));`);

    await tx(`ALTER TABLE categories ADD COLUMN IF NOT EXISTS tax_rate_id UUID REFERENCES tax_rates(id);`);

    // Note required on a reason, generalized beyond the 'other_' string
    // match the frontend used before (see server.js's /api/config,
    // inventory.js's saveStock, and the reason modal in
    // frontend/js/inventory.js). Defaults to FALSE so no existing
    // reason's behaviour changes by itself.
    await tx(`ALTER TABLE inventory_adjustment_reasons ADD COLUMN IF NOT EXISTS requires_note BOOLEAN NOT NULL DEFAULT FALSE`);
    await tx(`UPDATE inventory_adjustment_reasons SET requires_note = TRUE WHERE value IN ('other_increase', 'other_decrease')`);

    // sort_order needs a value strictly between two existing integers to
    // place the new reasons just before Other without touching any
    // existing row's sort_order - widen the column (every existing
    // integer value is preserved exactly, e.g. 5 becomes 5.00).
    await tx(`ALTER TABLE inventory_adjustment_reasons ALTER COLUMN sort_order TYPE NUMERIC(10,2) USING sort_order::numeric(10,2)`);

    // "Borrowed from another place" / "Paid back", and the lending pair
    // ("Lent out" / "Lent item returned") - additive only, each always
    // requires a note. Placed just before each direction's "Other"
    // entry; ON CONFLICT DO NOTHING so a manager can disable one later
    // without a restart re-enabling it.
    await tx(`
      INSERT INTO inventory_adjustment_reasons (value, display_name, direction, sort_order, enabled, requires_note)
      VALUES
        ('borrowed', 'Borrowed from another place', 'increase', 4.5, TRUE, TRUE),
        ('lent_returned', 'Lent item returned', 'increase', 4.6, TRUE, TRUE),
        ('paid_back', 'Paid back', 'decrease', 5.5, TRUE, TRUE),
        ('lent_out', 'Lent out', 'decrease', 5.6, TRUE, TRUE)
      ON CONFLICT (value) DO NOTHING;
    `);

    // ---- Part B: owner, team chat, my account (all additive) ----
    await tx(`ALTER TABLE users ADD COLUMN IF NOT EXISTS is_owner BOOLEAN NOT NULL DEFAULT FALSE;`);
    await tx(`ALTER TABLE users ADD COLUMN IF NOT EXISTS theme TEXT;`);
    // ---- Onboarding B: public registration, admin approval -------------------------------------------------
    // restaurants.status gains 'pending' (waiting for approval) and 'declined'. The restaurant row of an applicant exists from the
    // moment they register; the server gate (auth.js requireAuth) refuses everything but a status screen until approval.
    await tx(`
      CREATE TABLE IF NOT EXISTS onboarding_requests (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        restaurant_id UUID NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
        owner_user_id UUID,
        full_name TEXT NOT NULL,
        email TEXT NOT NULL,
        venue_name TEXT NOT NULL,
        country TEXT,
        city TEXT,
        pos_system TEXT,
        venue_type TEXT,
        business_id TEXT,
        staff_count INTEGER,
        applicant_note TEXT,
        status TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new','info_requested','approved','declined')),
        decline_reason TEXT,
        decline_message TEXT,
        declined_at TIMESTAMPTZ,
        delete_after TIMESTAMPTZ,
        decided_at TIMESTAMPTZ,
        decided_by TEXT,
        terms_accepted_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );`);
    await tx(`CREATE UNIQUE INDEX IF NOT EXISTS onboarding_requests_restaurant ON onboarding_requests (restaurant_id);`);
    await tx(`CREATE UNIQUE INDEX IF NOT EXISTS onboarding_requests_email ON onboarding_requests (lower(email));`);
    await tx(`CREATE INDEX IF NOT EXISTS onboarding_requests_status ON onboarding_requests (status, created_at DESC);`);
    await tx(`
      CREATE TABLE IF NOT EXISTS onboarding_messages (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        request_id UUID NOT NULL REFERENCES onboarding_requests(id) ON DELETE CASCADE,
        direction TEXT NOT NULL CHECK (direction IN ('admin','applicant')),
        body TEXT NOT NULL,
        author TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );`);
    await tx(`CREATE INDEX IF NOT EXISTS onboarding_messages_req ON onboarding_messages (request_id, created_at);`);
    await tx(`
      CREATE TABLE IF NOT EXISTS onboarding_notes (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        request_id UUID NOT NULL REFERENCES onboarding_requests(id) ON DELETE CASCADE,
        body TEXT NOT NULL,
        author TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );`);
    await tx(`
      CREATE TABLE IF NOT EXISTS onboarding_events (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        request_id UUID NOT NULL REFERENCES onboarding_requests(id) ON DELETE CASCADE,
        kind TEXT NOT NULL,
        actor TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );`);
    await tx(`CREATE INDEX IF NOT EXISTS onboarding_events_req ON onboarding_events (request_id, created_at);`);

    // Migration "onboarding_status_guard": restaurants.status may leave 'pending' / 'declined' ONLY inside a transaction whose code
    // set the session flag app.onboarding_transition with SET LOCAL / set_config(..., true):
    //   'approve' -> may move to 'trial' (the approve transaction); 'decline' -> may move 'pending' to 'declined'.
    // Any other UPDATE (a bug, a raw statement, a compromised admin route) is rejected by the database itself.
    await tx(`
      CREATE OR REPLACE FUNCTION onboarding_status_guard() RETURNS trigger AS $$
      DECLARE flag TEXT := COALESCE(current_setting('app.onboarding_transition', true), '');
      BEGIN
        IF OLD.status IN ('pending','declined') AND NEW.status IS DISTINCT FROM OLD.status THEN
          IF flag = 'approve' AND NEW.status = 'trial' THEN RETURN NEW; END IF;
          IF flag = 'decline' AND OLD.status = 'pending' AND NEW.status = 'declined' THEN RETURN NEW; END IF;
          RAISE EXCEPTION 'restaurants.status cannot leave % outside the onboarding approve/decline transaction', OLD.status USING ERRCODE = '42501';
        END IF;
        RETURN NEW;
      END;
      $$ LANGUAGE plpgsql;`);
    await tx(`DROP TRIGGER IF EXISTS restaurants_onboarding_status_guard ON restaurants;`);
    await tx(`CREATE TRIGGER restaurants_onboarding_status_guard BEFORE UPDATE OF status ON restaurants FOR EACH ROW EXECUTE FUNCTION onboarding_status_guard();`);
    // A live restaurant can never be turned back into 'pending' either (that would bypass the review).
    await tx(`
      CREATE OR REPLACE FUNCTION onboarding_no_pending_downgrade() RETURNS trigger AS $$
      BEGIN
        IF NEW.status IN ('pending','declined') AND OLD.status NOT IN ('pending','declined') THEN
          RAISE EXCEPTION 'a restaurant cannot be moved back to %', NEW.status USING ERRCODE = '42501';
        END IF;
        RETURN NEW;
      END;
      $$ LANGUAGE plpgsql;`);
    await tx(`DROP TRIGGER IF EXISTS restaurants_no_pending_downgrade ON restaurants;`);
    await tx(`CREATE TRIGGER restaurants_no_pending_downgrade BEFORE UPDATE OF status ON restaurants FOR EACH ROW EXECUTE FUNCTION onboarding_no_pending_downgrade();`);

    // Onboarding A: which kind of secret a person uses. Staff always 'pin' (4-6 digits); owners may choose a free 'password'.
    await tx(`ALTER TABLE users ADD COLUMN IF NOT EXISTS credential_type TEXT NOT NULL DEFAULT 'pin';`);
    await tx(`DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'users_credential_type_check') THEN ALTER TABLE users ADD CONSTRAINT users_credential_type_check CHECK (credential_type IN ('pin','password')); END IF; END $$;`);
    await tx(`DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'users_theme_check') THEN ALTER TABLE users ADD CONSTRAINT users_theme_check CHECK (theme IS NULL OR theme IN ('dark','light')); END IF; END $$;`);
    await tx(`ALTER TABLE sessions ADD COLUMN IF NOT EXISTS device_label TEXT;`);
    // Exactly one owner per restaurant (the index only constrains rows flagged as owner).
    await tx(`CREATE UNIQUE INDEX IF NOT EXISTS users_one_owner_per_restaurant ON users (restaurant_id) WHERE is_owner = TRUE;`);
    // Backfill: a restaurant with no owner gets its earliest-created active Manager. The choice is logged (restaurant id and username, nothing else).
    const needOwner = await tx(`
      SELECT r.id AS rid FROM restaurants r
      WHERE NOT EXISTS (SELECT 1 FROM users u WHERE u.restaurant_id = r.id AND u.is_owner = TRUE)`);
    for (const row of needOwner.rows) {
      const pick = await tx(`
        SELECT u.id, u.username FROM users u LEFT JOIN roles ro ON ro.id = u.role_id
        WHERE u.restaurant_id = $1 AND u.is_active = TRUE AND u.is_deleted = FALSE
          AND (CASE WHEN u.role_id IS NOT NULL THEN COALESCE(ro.is_system, FALSE) ELSE u.role = 'manager' END)
        ORDER BY u.created_at ASC, u.id ASC LIMIT 1`, [row.rid]);
      if (pick.rows[0]) {
        await tx(`UPDATE users SET is_owner = TRUE WHERE id = $1`, [pick.rows[0].id]);
        console.log(`owner migration: restaurant ${row.rid} -> owner "${pick.rows[0].username}"`);
      } else {
        console.log(`owner migration: restaurant ${row.rid} has no active Manager; no owner set`);
      }
    }
    await tx(`
      CREATE TABLE IF NOT EXISTS team_messages (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        restaurant_id UUID NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
        user_id UUID NOT NULL REFERENCES users(id),
        body TEXT NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        deleted_at TIMESTAMPTZ,
        deleted_by UUID REFERENCES users(id)
      );`);
    await tx(`CREATE INDEX IF NOT EXISTS team_messages_restaurant_idx ON team_messages (restaurant_id, created_at DESC, id DESC);`);
    await tx(`
      CREATE TABLE IF NOT EXISTS team_reads (
        user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        restaurant_id UUID NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
        last_read_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        PRIMARY KEY (user_id, restaurant_id)
      );`);
    // Contacting platform support is owner-only now (checked by users.is_owner, never by a switch): the old switch is hidden for good.
    // Stored role data keeps its value and is simply ignored.
    await tx(`UPDATE permission_definitions SET enabled = FALSE WHERE module = 'support' AND permission = 'use' AND enabled <> FALSE`);

    console.log('Migrations completed successfully.');
  });
}

module.exports = { runMigrations };