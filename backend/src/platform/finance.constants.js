'use strict';
// v1 is EUR only. This is the ONE place the currency is decided; the invoices/expenses tables carry a currency column
// (default 'EUR') so more currencies can be added later without a migration of existing rows.
module.exports = { CURRENCY: 'EUR' };
