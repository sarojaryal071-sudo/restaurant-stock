'use strict';
// The whole platform-admin feature is dormant unless this env var is exactly "true".
const enabled = () => process.env.PLATFORM_ADMIN_ENABLED === 'true';
module.exports = { enabled };
