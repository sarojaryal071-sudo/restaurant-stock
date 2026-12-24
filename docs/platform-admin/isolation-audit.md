# Tenant isolation audit (section 1)

Method: every route in `backend/server.js` was listed (78 route/action entries); every handler reads the tenant from
`req.auth.restaurantId` (set by `requireAuth` from the session row, never from the client). Ids that arrive from the
client were then attacked by the automated suite `backend/test/tenantIsolation.test.js` (restaurant A's manager against
restaurant B's data). A static scan of all SQL strings that touch a tenant table without `restaurant_id` (55 hits)
was reviewed: each is either a second step after a restaurant-scoped lookup of the same row, or a write that follows a
scoped existence check (preps, roles, staff delete, waiting-sales apply, adjustments reverse). Those paths are
covered by the attack tests (all fail safely).

## Scoping by route group
| Group | Routes | Tenant source | Client ids | Checked by test |
|---|---|---|---|---|
| Inventory | `/api?action=loadStock,saveStock,addCustomItem,updateItem,deleteItem,restoreItem` | session | itemId, categoryId, updates[].itemId | yes |
| Categories | `addCategory,updateCategory,deleteCategory,restoreCategory` | session | categoryId, taxRateId | yes |
| Recipes / preps | `listRecipes,getRecipe,createRecipe,updateRecipe,deleteRecipe,getRecipeCost,saveRecipeCosting,setIngredientCost,recordSale`, recipe categories, `/api/recipes/:id/batch(es)`, `/api/prep-batches/:id/reverse` | session | recipeId, inventoryItemId, categoryId | yes (batches: same pattern, scoped lookups) |
| Allocations | `listPending/getPendingAllocationDetails/resolvePendingAllocation` | session | allocationId, mappings | yes |
| Sales import / records / waiting | `/api/pos/sales/*` | session | importId, staffId, groupId, ids in decisions, itemId/recipeId in mappings | yes |
| Reports, audit log, adjustments | `/api/reports/*`, `/api/audit/*`, `/api/inventory/adjustments*` | session | adjustment id, staffId | yes |
| Stock intake, packages, barcode | `/api/stock-intake*`, `/api/packages*` | session | intake id, itemId, packageId | yes |
| Staff, roles, permissions | `/api/staff*`, `/api/roles*`, `/api/permissions` | session | user id, role id, copyFromRoleId | yes |
| Settings, tax, serving units, POS | `/api/settings*`, `/api/tax-rates*`, `/api/serving-units*`, `/api/pos/*` | session | tax id, unit id | yes |
| Public | `/api/ping`, `/api/config` (global unit/reason lists), `/api/getConfig`, `/api/login`, `/api/logout`, `/api/health` | none / own token | none | n/a |
| Sockets | none exist yet (section 3 adds them with their own tests) | - | - | - |

## Findings
| # | Where | Problem | Fix | Test |
|---|---|---|---|---|
| 1 | `updateItem` | `categoryId` from the client was accepted without checking it belongs to the restaurant: an item could be moved into another restaurant's category. | category must belong to the caller's restaurant (404 otherwise) | "A cannot reference B ids" |
| 2 | `addCustomItem` | same for a new item's `categoryId`: an item could be planted in another restaurant's category. | same check | same |

## Risks that are configuration, not code (not changed)
- `settings.requireAuth` defaults to `'false'` in a fresh database. While it is not `'true'`, `requireAuth` treats every
  request as staff of the OLDEST restaurant with no token. A multi-restaurant deployment must have `requireAuth = true`;
  the platform README says so and the deploy checklist checks it.
- `/api/getConfig` returns the first restaurant's name while `requireAuth` is off.
- `usernames` are matched globally at login (`username` + PIN hash). Staff usernames contain the restaurant code, so
  collisions are unlikely; PINs are unsalted SHA-256 (existing design, unchanged).
- The migration is not safe on a completely empty database (it ALTERs some tables before creating them), so the test
  harness clones the table structure of an already migrated local database into a throwaway schema.
