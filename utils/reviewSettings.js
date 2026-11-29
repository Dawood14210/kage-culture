// ================================================================
// KAGE Culture — Storefront review settings
// ----------------------------------------------------------------
// Stored in `app_settings`:
//   * `reviews_enabled`        -> '1' (default) | '0'
//   * `reviews_require_order`  -> '1' (default) | '0'
//   * `review_invite_enabled`  -> '1' (default) | '0'
//
// Defaults match the original storefront contract (reviews enabled, verified
// delivered order required) plus the Task-1 review invitation, which is ON by
// default so existing shops keep asking for reviews unless an admin turns it
// off. Every value is a plain '1'/'0' row, so the flags survive a cold start
// on Turso, sql.js and the in-memory fallback alike.
// ================================================================

const KEYS = Object.freeze({
  enabled: 'reviews_enabled',
  requireOrder: 'reviews_require_order',
  invite: 'review_invite_enabled'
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

// Every flag. The public storefront reads only `publicReviewSettings()` of
// this — the invitation flag is an admin/mail concern, not a page concern.
async function getReviewSettings(db) {
  if (!db || typeof db.getSetting !== 'function') {
    return { reviews_enabled: true, reviews_require_order: true, review_invite_enabled: true };
  }
  const [rawEnabled, rawRequireOrder, rawInvite] = await Promise.all([
    db.getSetting(KEYS.enabled),
    db.getSetting(KEYS.requireOrder),
    db.getSetting(KEYS.invite)
  ]);
  return {
    reviews_enabled: parseStoredBool(rawEnabled, true),
    reviews_require_order: parseStoredBool(rawRequireOrder, true),
    review_invite_enabled: parseStoredBool(rawInvite, true)
  };
}

// The exact shape GET /api/reviews/settings has always returned. Keeping it
// two-key preserves the shared-cache contract and every existing client.
function publicReviewSettings(settings) {
  const s = settings || {};
  return {
    reviews_enabled: s.reviews_enabled !== false,
    reviews_require_order: s.reviews_require_order !== false
  };
}

const FIELDS = {
  reviews_enabled: { key: KEYS.enabled, type: 'reviews_enabled' },
  reviews_require_order: { key: KEYS.requireOrder, type: 'reviews_require_order' },
  review_invite_enabled: { key: KEYS.invite, type: 'review_invite_enabled' }
};

async function updateReviewSettings(db, patch = {}) {
  const next = await getReviewSettings(db);
  for (const field of Object.keys(FIELDS)) {
    if (!Object.prototype.hasOwnProperty.call(patch, field)) continue;
    const parsed = parseInputBool(patch[field]);
    if (parsed === null) {
      const err = new Error(`${field} must be true or false.`);
      err.status = 400;
      throw err;
    }
    next[field] = parsed;
    await db.setSetting(FIELDS[field].key, parsed ? '1' : '0');
  }
  return next;
}

// Is the delivered-status invitation allowed by the shop settings?
async function isReviewInviteEnabled(db) {
  try {
    const settings = await getReviewSettings(db);
    return settings.review_invite_enabled !== false;
  } catch (_) {
    return true; // a settings read failure must not silently disable a default-on feature
  }
}

module.exports = {
  KEYS,
  getReviewSettings,
  publicReviewSettings,
  updateReviewSettings,
  isReviewInviteEnabled
};
