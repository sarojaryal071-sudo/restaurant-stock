// Default values for the remaining Settings sections.
// Only inventoryBehaviour and posIntegration are currently managed.
const DEFAULTS = {
  inventoryBehaviour: {
    negativeStockAllowed: false,
    showNegativeWarning: true
  },
  salesReport: {
    dateFormat: 'auto',
    ignoreWords: [],          // words removed from both sides when matching POS names
    readSizeFromName: true    // "12 cl" in a POS name is read as the serving size
  },
  posIntegration: {
    provider: 'None',
    status: 'Disconnected',
    last_sync: null,
    configuration: {},
    statistics: {
      totalSales: 0,
      lastSaleAt: null
    }
  }
};

module.exports = DEFAULTS;