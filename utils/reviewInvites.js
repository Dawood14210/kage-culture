// ================================================================
// KAGE Culture — delivered-order review invitations (Task 1)
// ----------------------------------------------------------------
// When an order FIRST moves to `delivered`, the status email additionally
// invites the customer to review the products they bought. The rules:
//
//   * only on a transition INTO delivered (never on a re-save of the same
//     status, never for any other status);
//   * only once per order — `orders.review_invite_sent_at` is the flag, set
//     only after the mail provider accepted the send. Moving a delivered
//     order away and back again therefore never sends a second request;
//   * products that already have a review for this order number are skipped,
//     so a two-product order that was half-reviewed only asks about the rest;
//   * the review-request toggle in app_settings can switch it off entirely —
//     then the delivered email is byte-for-byte the old one;
//   * ties are never built from anything sensitive: the link is SITE_URL +
//     /product/<id> + the order NUMBER (no phone, no address, no token).
//
// This module is pure decision logic + one write, so the route can call it
// inside its post-response email job without adding latency to the PATCH.
// ================================================================
const config = require('../config');
const { getConfiguredSiteUrl } = require('./siteUrl');

function parseItems(order) {
  if (Array.isArray(order && order.items)) return order.items;
  try {
    const parsed = JSON.parse((order && order.items_json) || '[]');
    return Array.isArray(parsed) ? parsed : [];
  } catch (_) {
    return [];
  }
}

// One entry per distinct product in the order, in first-seen order. A product
// bought in two sizes still gets a single "Review this product" button.
function productsFromOrder(order) {
  const seen = new Set();
  const products = [];
  for (const line of parseItems(order)) {
    const id = Number.parseInt(line && line.id, 10);
    if (!Number.isSafeInteger(id) || id < 1 || seen.has(id)) continue;
    seen.add(id);
    products.push({ id, name: String(line.name || `Product #${id}`) });
  }
  return products;
}

async function reviewedProductIds(db, orderNumber) {
  if (!orderNumber) return new Set();
  const rows = await db.prepare('SELECT id, product_id, order_number FROM reviews').all();
  const reviewed = new Set();
  const wanted = String(orderNumber).toUpperCase();
  for (const row of rows || []) {
    if (String(row.order_number || '').toUpperCase() !== wanted) continue;
    // Include every status: a rejected or pending review is still "they had
    // their say", and the API refuses a second one for the same order.
    reviewed.add(Number(row.product_id));
  }
  return reviewed;
}

/**
 * Decide whether this status change should carry a review invitation.
 *
 * @param db        shared database module
 * @param order     the row BEFORE the update (its review_invite_sent_at is read)
 * @param newStatus the status being written
 * @param options.oldStatus  the status being replaced
 * @param options.silent     true for the admin's silent Undo path
 * @param options.inviteEnabled resolved admin toggle (true/false)
 * @returns {Promise<{products: Array<{id:number,name:string}>, orderNumber:string}|null>}
 *          null when no invitation should be sent
 */
async function planReviewInvite(db, order, newStatus, options = {}) {
  if (!order) return null;
  const oldStatus = String(options.oldStatus || '').toLowerCase();
  const status = String(newStatus || '').toLowerCase();
  if (status !== 'delivered') return null;
  if (oldStatus === 'delivered') return null; // not a transition
  if (options.silent === true) return null;   // the Undo button never mails
  if (options.inviteEnabled === false) return null;
  if (order.review_invite_sent_at) return null; // already invited once

  const orderNumber = String(order.order_number || '').trim().toUpperCase();
  if (!orderNumber) return null;

  const products = productsFromOrder(order);
  if (!products.length) return null;

  const reviewed = await reviewedProductIds(db, orderNumber);
  const remaining = products.filter(p => !reviewed.has(p.id));
  if (!remaining.length) return null; // every product already reviewed

  // Link emails are suppressed when SITE_URL is unset — there is no origin to
  // build "/product/<id>?review=1&order=…" from. Decide that HERE (not in the
  // template) so the flag stays unset and the customer can still be invited
  // once the shop is configured.
  if (!getConfiguredSiteUrl()) return null;

  const limit = Math.max(1, Number(config.REVIEW_INVITE_MAX_PRODUCTS) || 6);
  return {
    orderNumber,
    products: remaining.slice(0, limit),
    remainingCount: Math.max(0, remaining.length - limit)
  };
}

// Record the invitation. `WHERE id = ?` is the one WHERE shape the in-memory
// fallback parses exactly, so the three backends behave identically.
async function markReviewInviteSent(db, orderId) {
  const at = new Date().toISOString();
  await db.prepare('UPDATE orders SET review_invite_sent_at = ? WHERE id = ?').run(at, orderId);
  await db.save();
  return at;
}

module.exports = {
  planReviewInvite,
  markReviewInviteSent,
  productsFromOrder,
  reviewedProductIds
};
