// ================================================================
// KAGE Culture — Storefront review settings
// ----------------------------------------------------------------
// Stored in `app_settings`:
//   * `reviews_enabled`       -> '1' (default) | '0'
//   * `reviews_require_order` -> '1' (default) | '0'
//
// Defaults match the original storefront contract (reviews enabled, verified
// delivered order required), so existing stores and tests behave identically
// until an admin explicitly flips a toggle.
// ================================================================

const KEYS = Object.freeze({
  enabled: 'reviews_enabled',
  requireOrder: 'reviews_require_order'
});

function parseStoredBool(raw, fallback) {
  if (raw === null || raw === undefined || raw === '') return fallback;
  const norm = String(raw).trim().toLowerCase();
  if (norm === '1' || norm === 'true' || norm === 'yes' || norm === 'on') return true;
  if (norm === '0' || norm === 'false' || norm === 'no' || norm === 'off') return false;
  return fallback;
}

function parseInputBool(raw) {
  if (typeof raw === 'boolean') return raw;
  if (typeof raw === 'number') return raw !== 0;
  if (typeof raw === 'string') {
    const norm = raw.trim().toLowerCase();
    if (norm === '1' || norm === 'true' || norm === 'yes' || norm === 'on') return true;
    if (norm === '0' || norm === 'false' || norm === 'no' || norm === 'off') return false;
  }
  return null;
}

async function getReviewSettings(db) {
  if (!db || typeof db.getSetting !== 'function') {
    return { reviews_enabled: true, reviews_require_order: true };
  }
  const [rawEnabled, rawRequireOrder] = await Promise.all([
    db.getSetting(KEYS.enabled),
    db.getSetting(KEYS.requireOrder)
  ]);
  return {
    reviews_enabled: parseStoredBool(rawEnabled, true),
    reviews_require_order: parseStoredBool(rawRequireOrder, true)
  };
}

async function updateReviewSettings(db, patch = {}) {
  const current = await getReviewSettings(db);
  let nextEnabled = current.reviews_enabled;
  let nextRequireOrder = current.reviews_require_order;

  if (Object.prototype.hasOwnProperty.call(patch, 'reviews_enabled')) {
    const parsed = parseInputBool(patch.reviews_enabled);
    if (parsed === null) {
      const err = new Error('reviews_enabled must be true or false.');
      err.status = 400;
      throw err;
    }
    nextEnabled = parsed;
    await db.setSetting(KEYS.enabled, parsed ? '1' : '0');
  }

  if (Object.prototype.hasOwnProperty.call(patch, 'reviews_require_order')) {
    const parsed = parseInputBool(patch.reviews_require_order);
    if (parsed === null) {
      const err = new Error('reviews_require_order must be true or false.');
      err.status = 400;
      throw err;
    }
    nextRequireOrder = parsed;
    await db.setSetting(KEYS.requireOrder, parsed ? '1' : '0');
  }

  return {
    reviews_enabled: nextEnabled,
    reviews_require_order: nextRequireOrder
  };
}

module.exports = {
  KEYS,
  getReviewSettings,
  updateReviewSettings
};
