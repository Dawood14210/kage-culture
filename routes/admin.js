// ================================================================
// KAGE Culture — Admin stats, upload, newsletter, clan, coming-soon routes
// ================================================================
const express = require('express');
const crypto = require('crypto');
const path = require('path');
const multer = require('multer');
const config = require('../config');
const { requireCsrf } = require('../middleware/csrf');
const { requireAuth } = require('../middleware/auth');
const { describeMailConfig } = require('../utils/mailConfig');
const { verifyEmailTransport } = require('../utils/email');
const { persistImage, removeImage } = require('../utils/helpers');
const categoryCards = require('../utils/categoryCards');
const categoryCardImage = require('../utils/categoryCardImage');
const productShape = require('../utils/productShape');
const sizeStock = require('../utils/sizes');
const productOptions = require('../utils/productOptions');

// SECURITY: without fileFilter, /api/upload accepted ANY file (e.g. .html/.js
// payloads served from /uploads). Allow raster types only; SVG can execute
// scripts when served from this origin.
const ALLOWED_IMAGE_EXTENSIONS = new Set(['.jpeg', '.jpg', '.png', '.gif', '.webp']);
const ALLOWED_IMAGE_MIME_TYPES = new Set(['image/jpeg', 'image/jpg', 'image/png', 'image/gif', 'image/webp']);
const IMAGE_FILE_FILTER = (req, file, cb) => {
  const extension = path.extname(file.originalname || '').toLowerCase();
  const mimeType = String(file.mimetype || '').toLowerCase();
  if (ALLOWED_IMAGE_EXTENSIONS.has(extension) && ALLOWED_IMAGE_MIME_TYPES.has(mimeType)) cb(null, true);
  else { const err = new Error('Only image files (JPEG, PNG, GIF, WebP) are allowed'); err.status = 400; cb(err); }
};

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 8 * 1024 * 1024 },
  fileFilter: IMAGE_FILE_FILTER
});

const demoProducts = require('../utils/demoProducts');

module.exports = function createAdminRoutes(db) {
  const router = express.Router();
  const LOW_STOCK_THRESHOLD = config.LOW_STOCK_THRESHOLD;

  // --- Products (admin) ---
  // The public catalog deliberately omits internal columns (unit_cost drives
  // the P&L and must stay private). The panel reads the full shape from here
  // instead — requireAuth only; GETs carry no CSRF token.
  // ----------------------------------------------------------------
  // Email diagnostics — "why is nobody receiving email?"
  // ----------------------------------------------------------------
  // Misconfigured mail is invisible from the storefront: orders still return
  // 201 and signups still succeed. This reports *what* is wrong (never the
  // password) and can optionally perform a live SMTP handshake.
  //   GET  /api/admin/email/diagnostics
  //   POST /api/admin/email/diagnostics/verify   (live auth check)
  router.get('/api/admin/email/diagnostics', requireAuth, (req, res) => {
    const status = describeMailConfig();
    res.json({ ...status, password: status.hasPassword ? 'set (hidden)' : 'missing' });
  });

  router.post('/api/admin/email/diagnostics/verify', requireAuth, requireCsrf, async (req, res) => {
    const status = describeMailConfig();
    const check = await verifyEmailTransport();
    res.json({ config: { ...status, password: status.hasPassword ? 'set (hidden)' : 'missing' }, handshake: check });
  });

  router.get('/api/admin/products', requireAuth, async (req, res) => {
    try {
      const products = await db.prepare(`SELECT ${productShape.ADMIN_PRODUCT_SELECT} FROM products ORDER BY created_at DESC, id DESC`).all();
      const sold = await productShape.getSoldCounts(db);
      const revAgg = await productShape.loadReviewAggregates(db);
      const sizeStockById = await sizeStock.loadAllSizeStock(db);
      const colorSizeStockById = await productOptions.loadAllColorSizeStock(db);
      res.json(products.map(p => productShape.shapeAdminProduct(p, {
        size_stock: sizeStockById.get(Number(p.id)) || null,
        color_size_stock: colorSizeStockById.get(Number(p.id)) || null,
        sold_count: sold.get(Number(p.id)) || 0,
        order_count: sold.get(Number(p.id)) || 0, // unchanged: mirrors sold_count
        ...productShape.ratingFields(revAgg.get(Number(p.id)))
      })));
    } catch (err) {
      console.error('admin products route failed:', err && err.message ? err.message : err);
      res.status(500).json({ error: 'Something went wrong loading products.' });
    }
  });

  router.get('/api/admin/products/:id', requireAuth, async (req, res) => {
    try {
      const p = await db.prepare(`SELECT ${productShape.ADMIN_PRODUCT_SELECT} FROM products WHERE id = ?`).get(req.params.id);
      if (!p) return res.status(404).json({ error: 'Product not found' });
      const sold = await productShape.getSoldCounts(db);
      const revAgg = await productShape.loadReviewAggregates(db);
      res.json(productShape.shapeAdminProduct(p, {
        size_stock: await sizeStock.loadSizeStock(db, p.id),
        color_size_stock: await productOptions.loadColorSizeStock(db, p.id),
        sold_count: sold.get(Number(p.id)) || 0,
        order_count: sold.get(Number(p.id)) || 0, // unchanged: mirrors sold_count
        ...productShape.ratingFields(revAgg.get(Number(p.id)))
      }));
    } catch (err) {
      console.error('admin products route failed:', err && err.message ? err.message : err);
      res.status(500).json({ error: 'Something went wrong loading the product.' });
    }
  });

  // --- Dashboard stats ---
  router.get('/api/admin/stats/dashboard', requireAuth, async (req, res) => {
    try {
      const prodCount = (await db.prepare('SELECT COUNT(*) as c FROM products').get()).c;
      const orderCount = (await db.prepare('SELECT COUNT(*) as c FROM orders').get()).c;
      // Cancelled orders are not revenue — exclude them so the dashboard card
      // matches reality (it previously counted refunds as sales).
      const revenue = (await db.prepare("SELECT COALESCE(SUM(total), 0) as s FROM orders WHERE status != ?").get('cancelled')).s;
      const pendingOrders = (await db.prepare("SELECT COUNT(*) as c FROM orders WHERE status = 'pending'").get()).c;
      const deliveredOrders = (await db.prepare("SELECT COUNT(*) as c FROM orders WHERE status = 'delivered'").get()).c;
      const outOfStock = (await db.prepare('SELECT COUNT(*) as c FROM products WHERE in_stock = 0').get()).c;
      const lowStockCount = (await db.prepare('SELECT COUNT(*) as c FROM products WHERE stock_qty IS NOT NULL AND stock_qty > 0 AND stock_qty < ?').get(LOW_STOCK_THRESHOLD)).c;
      const recentOrders = (await db.prepare('SELECT id, order_number, customer_name, total, status, created_at FROM orders ORDER BY created_at DESC, id DESC LIMIT 10').all());
      // The segmented Orders tabs need live counts for EVERY status, not just
      // pending/delivered. Reduce in JS so sql.js, Turso and the mem adapter
      // all agree (no GROUP BY parser in the fallback adapter).
      const ordersByStatus = {};
      for (const row of await db.prepare('SELECT status FROM orders').all()) {
        const key = row.status || 'pending';
        ordersByStatus[key] = (Number(ordersByStatus[key]) || 0) + 1;
      }
      res.json({ products: prodCount, orders: orderCount, revenue: Math.round(revenue), pendingOrders, deliveredOrders, outOfStock, lowStockCount, lowStockThreshold: LOW_STOCK_THRESHOLD, ordersByStatus, recentOrders });
    } catch (err) { console.error('admin route failed:', err.message); res.status(500).json({ error: 'Something went wrong. Please try again.' }); }
  });

  // --- Sales summary ---
  router.get('/api/admin/stats/sales', requireAuth, async (req, res) => {
    try {
      const now = new Date();
      // Boundaries MUST use the same 'YYYY-MM-DD HH:MM:SS' format as the stored
      // created_at column (ISO 'T'/'Z' strings compared lexicographically against
      // space-separated ones drop every row on the boundary date — Revenue Today
      // was permanently 0). Boundaries are the UTC instant of the local day/week/
      // month start, formatted to match storage. Week starts Monday, matching the
      // P&L weekly buckets.
      const toTs = (d) => d.toISOString().replace('T', ' ').slice(0, 19);
      const todayStart = toTs(new Date(now.getFullYear(), now.getMonth(), now.getDate()));
      const weekStart = toTs(new Date(now.getFullYear(), now.getMonth(), now.getDate() - ((now.getDay() || 7) - 1)));
      const monthStart = toTs(new Date(now.getFullYear(), now.getMonth(), 1));
      const revToday = (await db.prepare("SELECT COALESCE(SUM(total), 0) as s FROM orders WHERE status != ? AND created_at >= ?").get('cancelled', todayStart)).s;
      const revWeek = (await db.prepare("SELECT COALESCE(SUM(total), 0) as s FROM orders WHERE status != ? AND created_at >= ?").get('cancelled', weekStart)).s;
      const revMonth = (await db.prepare("SELECT COALESCE(SUM(total), 0) as s FROM orders WHERE status != ? AND created_at >= ?").get('cancelled', monthStart)).s;
      const statusCounts = (await db.prepare('SELECT status, COUNT(*) as c FROM orders GROUP BY status').all());
      const byStatus = {}; statusCounts.forEach(r => { byStatus[r.status] = r.c; });
      const allOrders = (await db.prepare('SELECT items_json FROM orders WHERE status != ?').all('cancelled'));
      const unitMap = {};
      for (const o of allOrders) { let items = []; try { items = JSON.parse(o.items_json || '[]'); } catch (e) { items = []; } for (const it of items) { unitMap[it.id] = (unitMap[it.id] || 0) + (Number(it.qty) || 1); } }
      let bestProduct = null; let bestUnits = 0;
      for (const [pid, units] of Object.entries(unitMap)) { if (units > bestUnits) { bestUnits = units; const p = await db.prepare('SELECT id, name FROM products WHERE id = ?').get(Number(pid)); bestProduct = p ? p.name : ('Product #' + pid); } }
      res.json({ revenueToday: Math.round(revToday), revenueWeek: Math.round(revWeek), revenueMonth: Math.round(revMonth), ordersByStatus: byStatus, bestProduct: bestProduct ? { name: bestProduct, units: bestUnits } : null });
    } catch (err) { console.error('admin route failed:', err.message); res.status(500).json({ error: 'Something went wrong. Please try again.' }); }
  });

  // --- P&L stats ---
  router.get('/api/admin/stats/pnl', requireAuth, async (req, res) => {
    try {
      const period = ['daily', 'weekly', 'monthly'].includes(req.query.period) ? req.query.period : 'daily';
      // Cancelled orders must not contribute revenue, cost or profit.
      const orders = await db.prepare("SELECT total, created_at, items_json FROM orders WHERE status != ? ORDER BY created_at ASC, id ASC").all('cancelled');
      const pad = (n) => String(n).padStart(2, '0');
      const dayKey = (d) => d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
      const monthKey = (d) => d.getFullYear() + '-' + pad(d.getMonth() + 1);
      const parseTs = (ts) => new Date(String(ts || '').replace('T', ' ').replace(/-/g, '/'));
      const buckets = []; const now = new Date();
      if (period === 'daily') { for (let i = 13; i >= 0; i--) { const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - i); buckets.push({ key: dayKey(d), label: d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }), revenue: 0, cost: 0, profit: 0 }); } }
      else if (period === 'weekly') { for (let i = 11; i >= 0; i--) { const end = new Date(now.getFullYear(), now.getMonth(), now.getDate() - (now.getDay() || 7) + 1 + 6 - i * 7); const start = new Date(end); start.setDate(end.getDate() - 6); buckets.push({ key: dayKey(start), label: start.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }) + ' – ' + end.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }), revenue: 0, cost: 0, profit: 0 }); } }
      else { for (let i = 11; i >= 0; i--) { const d = new Date(now.getFullYear(), now.getMonth() - i, 1); buckets.push({ key: monthKey(d), label: d.toLocaleDateString('en-GB', { month: 'short', year: '2-digit' }), revenue: 0, cost: 0, profit: 0 }); } }
      const bucketFor = (ts) => { const d = parseTs(ts); if (isNaN(d.getTime())) return null; if (period === 'daily') return dayKey(d); if (period === 'weekly') { const monday = new Date(d); monday.setDate(d.getDate() - ((d.getDay() || 7) - 1)); return dayKey(monday); } return monthKey(d); };
      // Pre-fetch all product costs for legacy order items
      const allProducts = await db.prepare('SELECT id, unit_cost, price, sale_price FROM products').all();
      const productCostMap = {}; for (const p of allProducts) { productCostMap[p.id] = p; }
      let bucketedOrders = 0;
      for (const o of orders) {
        const items = JSON.parse(o.items_json || '[]'); let cost = 0;
        for (const it of items) {
          if (it.cost) { cost += it.cost; continue; }
          const p = it.id ? productCostMap[it.id] : null;
          const unit = (p && p.sale_price && p.sale_price < p.price) ? p.sale_price : (p ? p.price : null);
          const unitCost = (p && p.unit_cost && p.unit_cost > 0) ? p.unit_cost : (unit ? Math.round(unit * 0.55) : 0);
          cost += unitCost * (it.qty || 1);
        }
        const revenue = o.total; const profit = revenue - cost;
        const bk = buckets.find(b => b.key === bucketFor(o.created_at));
        if (bk) { bk.revenue += revenue; bk.cost += cost; bk.profit += profit; bucketedOrders++; }
      }
      const totals = buckets.reduce((acc, b) => { acc.revenue += b.revenue; acc.cost += b.cost; acc.profit += b.profit; return acc; }, { revenue: 0, cost: 0, profit: 0 });
      res.json({ period, labels: buckets.map(b => b.label), revenue: buckets.map(b => Math.round(b.revenue)), cost: buckets.map(b => Math.round(b.cost)), profit: buckets.map(b => Math.round(b.profit)), summary: { revenue: Math.round(totals.revenue), cost: Math.round(totals.cost), profit: Math.round(totals.profit), orders: bucketedOrders } });
    } catch (err) { console.error('admin route failed:', err.message); res.status(500).json({ error: 'Something went wrong. Please try again.' }); }
  });

  // --- Image upload (standalone) ---
  router.post('/api/upload', requireCsrf, requireAuth, upload.single('image'), async (req, res) => {
    try {
      if (!req.file) return res.status(400).json({ error: 'No file uploaded.' });
      const url = await persistImage(req.file.buffer, req.file.originalname); res.json({ url });
    } catch (err) {
      console.error('upload failed:', err && err.message ? err.message : err);
      if (err && err.publicMessage) return res.status(err.status || 500).json({ error: err.publicMessage, code: err.code });
      res.status(500).json({ error: 'Something went wrong. Please try again.' });
    }
  });

  // --- Homepage category cards ---
  // The home strip's cards are fully admin-managed: the ordered list (which
  // cards exist, their name / description / link) lives in app_settings as
  // `category_cards.list.v1`, and each card's chosen photo lives beside it as
  // `category_card.<id>.image`. With no photo override the storefront renders
  // the bundled file (or the neutral placeholder for custom cards), so
  // "reset" is a delete. GET returns { cards, removed }: the current cards and
  // the built-ins that were taken off the strip (restorable).
  const readCategoryCardState = () => categoryCards.loadCategoryCardsAdmin(db);

  router.get('/api/admin/category-cards', requireAuth, async (req, res) => {
    try {
      res.setHeader('Cache-Control', 'no-store');
      res.json(await readCategoryCardState());
    } catch (err) {
      console.error('category card read failed:', err && err.message ? err.message : err);
      res.status(500).json({ error: 'Something went wrong. Please try again.' });
    }
  });

  // Add a card. Text is validated server-side (name required, description and
  // link capped/sanitised, link internal-path-or-https only) because the
  // values end up as escaped markup in the storefront tile. The new card is
  // appended; its photo is a second call to the image route below.
  router.post('/api/admin/category-cards', requireCsrf, requireAuth, async (req, res) => {
    try {
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const list = await categoryCards.readCardList(db);
      if (list.length >= config.MAX_CATEGORY_CARDS) {
        return res.status(400).json({ error: `The home page strip holds at most ${config.MAX_CATEGORY_CARDS} cards. Remove one before adding another.` });
      }
      const label = categoryCards.sanitizeCardText(body.label, config.MAX_CATEGORY_CARD_LABEL);
      if (!label) return res.status(400).json({ error: 'Give the card a name (required).' });
      const desc = categoryCards.sanitizeCardText(body.desc, config.MAX_CATEGORY_CARD_DESC);
      const href = categoryCards.normalizeCardHref(body.href, config.CATEGORY_CARD_DEFAULT_HREF);
      if (!href) return res.status(400).json({ error: 'The link must be an internal path like /collection/anime or a full https:// URL.' });
      const entry = { id: categoryCards.newCustomCardId(), label, desc, href };
      list.push(entry);
      await categoryCards.saveCardList(db, list);
      res.json({ ok: true, card: entry, ...(await readCategoryCardState()) });
    } catch (err) {
      console.error('category card create failed:', err && err.message ? err.message : err);
      res.status(500).json({ error: 'Something went wrong. Please try again.' });
    }
  });

  // Edit one card's text (name / description / link). Photo swaps keep using
  // the dedicated image routes. The id must be a card currently on the list.
  router.patch('/api/admin/category-cards/:id', requireCsrf, requireAuth, async (req, res) => {
    try {
      const cardId = String(req.params.id || '');
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const list = await categoryCards.readCardList(db);
      const entry = list.find(item => item.id === cardId);
      if (!entry) return res.status(404).json({ error: 'Unknown category card.' });
      if (!('label' in body) && !('desc' in body) && !('href' in body)) {
        return res.status(400).json({ error: 'Nothing to update — send label, desc or href.' });
      }
      if ('label' in body) {
        const label = categoryCards.sanitizeCardText(body.label, config.MAX_CATEGORY_CARD_LABEL);
        if (!label) return res.status(400).json({ error: 'Give the card a name (required).' });
        entry.label = label;
      }
      if ('desc' in body) entry.desc = categoryCards.sanitizeCardText(body.desc, config.MAX_CATEGORY_CARD_DESC);
      if ('href' in body) {
        const href = categoryCards.normalizeCardHref(body.href, entry.href);
        if (!href) return res.status(400).json({ error: 'The link must be an internal path like /collection/anime or a full https:// URL.' });
        entry.href = href;
      }
      await categoryCards.saveCardList(db, list);
      res.json({ ok: true, ...(await readCategoryCardState()) });
    } catch (err) {
      console.error('category card edit failed:', err && err.message ? err.message : err);
      res.status(500).json({ error: 'Something went wrong. Please try again.' });
    }
  });

  // Remove one card from the strip. Built-ins are reversible — the entry is
  // dropped from the list but the defaults stay in code, so "Restore" (and the
  // card's stored photo) come back. Custom cards are deleted for good: their
  // uploaded photo files go with them. The strip always keeps at least one
  // card so the home page never shows an empty category band.
  router.delete('/api/admin/category-cards/:id', requireCsrf, requireAuth, async (req, res) => {
    try {
      const cardId = String(req.params.id || '');
      const list = await categoryCards.readCardList(db);
      const idx = list.findIndex(item => item.id === cardId);
      if (idx === -1) return res.status(404).json({ error: 'Unknown category card.' });
      if (list.length <= 1) return res.status(400).json({ error: 'Keep at least one card on the home page.' });
      const [removed] = list.splice(idx, 1);
      await categoryCards.saveCardList(db, list);
      if (!categoryCards.isBuiltInCardId(removed.id)) {
        // A custom card has no bundled fallback: clean up its override rows
        // and delete the uploaded photo (main + variants) it pointed at.
        const image = await db.getSetting(categoryCards.settingKeyFor(removed.id));
        await db.deleteSetting(categoryCards.settingKeyFor(removed.id));
        await db.deleteSetting(categoryCards.altKeyFor(removed.id));
        await db.deleteSetting(categoryCards.metaKeyFor(removed.id));
        if (image && categoryCards.isAcceptableImageUrl(image)) {
          try { await removeImage(image); } catch (err) { console.error('removed card photo cleanup failed:', err && err.message ? err.message : err); }
        }
      }
      res.json({ ok: true, ...(await readCategoryCardState()) });
    } catch (err) {
      console.error('category card remove failed:', err && err.message ? err.message : err);
      res.status(500).json({ error: 'Something went wrong. Please try again.' });
    }
  });

  // Bring a removed built-in card back. Its stored photo override (if any)
  // was kept, so the card returns exactly as it was.
  router.post('/api/admin/category-cards/:id/restore', requireCsrf, requireAuth, async (req, res) => {
    try {
      const cardId = String(req.params.id || '');
      if (!categoryCards.isBuiltInCardId(cardId)) return res.status(404).json({ error: 'Unknown category card.' });
      const list = await categoryCards.readCardList(db);
      if (list.some(item => item.id === cardId)) return res.status(400).json({ error: 'That card is already on the home page.' });
      if (list.length >= config.MAX_CATEGORY_CARDS) {
        return res.status(400).json({ error: `The home page strip holds at most ${config.MAX_CATEGORY_CARDS} cards. Remove one before restoring another.` });
      }
      list.splice(categoryCards.restorePositionInList(list, cardId), 0, categoryCards.defaultEntryFor(cardId));
      await categoryCards.saveCardList(db, list);
      res.json({ ok: true, ...(await readCategoryCardState()) });
    } catch (err) {
      console.error('category card restore failed:', err && err.message ? err.message : err);
      res.status(500).json({ error: 'Something went wrong. Please try again.' });
    }
  });

  // Upload replacement photo for one card. The previous photo is deleted only
  // after the new URL is safely stored, so a failed write never leaves the card
  // pointing at a deleted object.
  router.post('/api/admin/category-cards/:id/image', requireCsrf, requireAuth, upload.single('image'), async (req, res) => {
    try {
      const cardId = String(req.params.id || '');
      const list = await categoryCards.readCardList(db);
      if (!list.some(item => item.id === cardId)) return res.status(404).json({ error: 'Unknown category card.' });
      if (!req.file) return res.status(400).json({ error: 'Choose a photo to upload.' });
      // Category photos used to be stored exactly as uploaded, which is how a
      // 2.7 MB phone PNG ended up behind a 104 px circle. They now go through
      // the same sharp treatment as product photos: <=600 px long edge, WebP
      // q78, plus a 300 px variant for the small circle. Any failure falls back
      // to the plain upload, so an optimisation problem can never block a
      // photo change.
      const optimised = await categoryCardImage.optimiseCardUpload(req.file.buffer);
      const url = optimised.optimised
        ? optimised.url
        : await persistImage(req.file.buffer, req.file.originalname);
      const previous = await db.getSetting(categoryCards.settingKeyFor(cardId));
      await db.setSetting(categoryCards.settingKeyFor(cardId), url);
      if (optimised.optimised) {
        await db.setSetting(categoryCards.metaKeyFor(cardId), JSON.stringify({
          v: 1,
          width: optimised.width,
          height: optimised.height,
          variants: optimised.variantUrl ? { [String(categoryCardImage.VARIANT_WIDTH)]: optimised.variantUrl } : {}
        }));
      } else {
        // Stale metadata would advertise a srcset for a file that is not the
        // one now stored.
        await db.deleteSetting(categoryCards.metaKeyFor(cardId));
      }
      // Only delete an override we replaced — never the bundled file.
      if (previous && previous !== url && categoryCards.isAcceptableImageUrl(previous)) {
        try { await removeImage(previous); } catch (err) { console.error('old card photo cleanup failed:', err && err.message ? err.message : err); }
      }
      res.json({ ok: true, ...(await readCategoryCardState()) });
    } catch (err) {
      console.error('category card upload failed:', err && err.message ? err.message : err);
      if (err && err.publicMessage) return res.status(err.status || 500).json({ error: err.publicMessage, code: err.code });
      res.status(500).json({ error: 'Something went wrong. Please try again.' });
    }
  });

  // Reset one card back to the bundled photo.
  router.delete('/api/admin/category-cards/:id/image', requireCsrf, requireAuth, async (req, res) => {
    try {
      const cardId = String(req.params.id || '');
      const list = await categoryCards.readCardList(db);
      if (!list.some(item => item.id === cardId)) return res.status(404).json({ error: 'Unknown category card.' });
      const previous = await db.getSetting(categoryCards.settingKeyFor(cardId));
      await db.deleteSetting(categoryCards.settingKeyFor(cardId));
      await db.deleteSetting(categoryCards.metaKeyFor(cardId));
      if (previous && categoryCards.isAcceptableImageUrl(previous)) {
        try { await removeImage(previous); } catch (err) { console.error('card photo cleanup failed:', err && err.message ? err.message : err); }
      }
      res.json({ ok: true, ...(await readCategoryCardState()) });
    } catch (err) {
      console.error('category card reset failed:', err && err.message ? err.message : err);
      res.status(500).json({ error: 'Something went wrong. Please try again.' });
    }
  });

  // --- Newsletter ---
  // One-click unsubscribe (CONTENT-2): every subscriber row carries a random
  // token. The token IS the credential — possession of the link authorises the
  // removal, so the unsubscribe endpoints intentionally skip CSRF (an attacker
  // who cannot guess 192 bits of token gains nothing from a forged request,
  // and email clients must reach the confirm page without a session).
  function newUnsubscribeToken() {
    return crypto.randomBytes(24).toString('hex');
  }
  async function subscriberToken(db, id, current) {
    // Lazy repair for rows that predate the token backfill (or backends where
    // the bootstrap step has not run yet): mint on demand, then reuse forever.
    if (current) return current;
    const token = newUnsubscribeToken();
    await db.prepare('UPDATE newsletter_subscribers SET unsubscribe_token = ? WHERE id = ?').run(token, id);
    return token;
  }
  function unsubscribePage({ heading, body, token }) {
    const safe = String(body || '').replace(/&/g, '&amp;').replace(/</g, '&lt;');
    return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8" />` +
      `<meta name="viewport" content="width=device-width, initial-scale=1" />` +
      `<meta name="robots" content="noindex, nofollow" />` +
      `<title>${heading} — KAGE Culture</title>` +
      `<style>body{font-family:Archivo,system-ui,sans-serif;background:#D9D4C8;color:#1A1815;` +
      `display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;padding:24px;box-sizing:border-box}` +
      `.card{background:#CFC9BA;border:1px solid #B9B2A1;border-radius:12px;padding:32px;max-width:440px;width:100%;text-align:center}` +
      `h1{font-size:1.3rem;margin:0 0 12px}p{font-size:.9rem;line-height:1.6;color:#3D3931}` +
      `.btn{display:inline-block;margin-top:16px;padding:.7rem 1.6rem;border-radius:8px;font-weight:700;font-size:.85rem;` +
      `cursor:pointer;text-decoration:none;border:1px solid #1A1815}` +
      `.btn-primary{background:#1A1815;color:#fff}.btn-ghost{background:transparent;color:#1A1815;margin-left:8px}</style></head>` +
      `<body><div class="card"><h1>${heading}</h1><p>${safe}</p>` +
      (token
        ? `<form method="POST" action="/api/newsletter/unsubscribe">` +
          `<input type="hidden" name="token" value="${String(token).replace(/[^a-f0-9]/g, '')}" />` +
          `<button class="btn btn-primary" type="submit">Yes, unsubscribe me</button>` +
          `<a class="btn btn-ghost" href="/">Keep me subscribed</a></form>`
        : `<p><a class="btn btn-primary" href="/">Back to the shop</a></p>`) +
      `</div></body></html>`;
  }
  function maskedEmail(email) {
    const [user, domain] = String(email || '').split('@');
    if (!user || !domain) return 'this address';
    return user.slice(0, 2) + '•••@' + domain;
  }
  router.post('/api/newsletter', requireCsrf, async (req, res) => {
    try {
      const { email } = req.body || {};
      if (!email || typeof email !== 'string') return res.status(400).json({ error: 'Please provide a valid email address.' });
      const clean = email.trim().toLowerCase();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(clean)) return res.status(400).json({ error: 'Please provide a valid email address.' });
      const existing = await db.prepare('SELECT id, unsubscribed, unsubscribe_token FROM newsletter_subscribers WHERE LOWER(TRIM(email)) = ?').get(clean);
      if (existing) {
        const token = await subscriberToken(db, existing.id, existing.unsubscribe_token);
        // NOTE: the manage link is returned to whoever posts the address. D3
        // decided SMTP-only with no campaign mailer, so there is no private
        // delivery channel; possession of the link only permits unsubscribing
        // (reversible by resubscribing), and guessing a token is infeasible.
        const unsubscribe_url = '/newsletter/unsubscribe?token=' + token;
        if (existing.unsubscribed) {
          await db.prepare('UPDATE newsletter_subscribers SET unsubscribed = 0 WHERE id = ?').run(existing.id);
          return res.json({ success: true, message: 'Welcome back to the clan!', unsubscribe_url });
        }
        return res.json({ success: true, message: 'You are already subscribed!', unsubscribe_url });
      }
      const token = newUnsubscribeToken();
      await db.prepare('INSERT INTO newsletter_subscribers (email, unsubscribe_token) VALUES (?, ?)').run(clean, token);
      res.json({ success: true, message: 'Welcome to the clan!', unsubscribe_url: '/newsletter/unsubscribe?token=' + token });
    } catch (err) { res.status(500).json({ error: 'Something went wrong.' }); }
  });

  // Confirm page first: mail clients prefetch GET links, which would silently
  // unsubscribe people if GET performed the removal. The POST below does it.
  router.get('/newsletter/unsubscribe', async (req, res) => {
    try {
      res.setHeader('Cache-Control', 'no-store');
      const token = String((req.query && req.query.token) || '');
      if (!token) return res.status(400).type('html').send(unsubscribePage({ heading: 'Link incomplete', body: 'This unsubscribe link is missing its token. Please use the full link.' }));
      const row = await db.prepare('SELECT id, email, unsubscribed FROM newsletter_subscribers WHERE unsubscribe_token = ?').get(token);
      if (!row) return res.status(404).type('html').send(unsubscribePage({ heading: 'Link not recognised', body: 'This unsubscribe link is invalid or was already used for a removed address.' }));
      if (row.unsubscribed) return res.status(200).type('html').send(unsubscribePage({ heading: 'Already unsubscribed', body: `${maskedEmail(row.email)} is not on the newsletter list.` }));
      return res.status(200).type('html').send(unsubscribePage({
        heading: 'Unsubscribe?',
        body: `Stop newsletter email to ${maskedEmail(row.email)}? You can resubscribe anytime.`,
        token
      }));
    } catch (err) { res.status(500).json({ error: 'Something went wrong.' }); }
  });

  // Accepts both JSON (fetch) and urlencoded (the confirm-page form above).
  router.post('/api/newsletter/unsubscribe', express.urlencoded({ extended: false }), async (req, res) => {
    try {
      const token = String((req.body && req.body.token) || '');
      if (!token) return res.status(400).json({ error: 'This unsubscribe link is missing its token.' });
      const row = await db.prepare('SELECT id, unsubscribed FROM newsletter_subscribers WHERE unsubscribe_token = ?').get(token);
      if (!row) return res.status(404).json({ error: 'This unsubscribe link is invalid.' });
      if (!row.unsubscribed) {
        await db.prepare('UPDATE newsletter_subscribers SET unsubscribed = 1 WHERE id = ?').run(row.id);
      }
      const wantsHtml = String(req.headers.accept || '').includes('text/html');
      if (wantsHtml) {
        res.setHeader('Cache-Control', 'no-store');
        return res.status(200).type('html').send(unsubscribePage({ heading: 'Unsubscribed', body: 'You are off the newsletter list. Sorry to see you go — the door stays open.' }));
      }
      res.json({ success: true, message: 'You have been unsubscribed.' });
    } catch (err) { res.status(500).json({ error: 'Something went wrong.' }); }
  });

  // --- KAGE Clan join ---
  router.post('/api/clan-join', requireCsrf, async (req, res) => {
    try {
      const { email } = req.body || {};
      if (!email || typeof email !== 'string') return res.status(400).json({ error: 'Please provide a valid email address.' });
      const clean = email.trim().toLowerCase();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(clean)) return res.status(400).json({ error: 'Please provide a valid email address.' });
      const allOrders = await db.prepare('SELECT items_json FROM orders WHERE LOWER(TRIM(email)) = ?').all(clean);
      let totalShirts = 0;
      for (const o of allOrders) { const items = JSON.parse(o.items_json || '[]'); for (const it of items) { totalShirts += (it.qty || 0); } }
      if (totalShirts < config.CLAN_THRESHOLD) return res.status(403).json({ error: `You need to order at least ${config.CLAN_THRESHOLD} shirts to join the KAGE Clan.` });
      const existing = await db.prepare('SELECT id FROM newsletter_subscribers WHERE LOWER(TRIM(email)) = ?').get(clean);
      if (!existing) await db.prepare('INSERT INTO newsletter_subscribers (email, unsubscribe_token) VALUES (?, ?)').run(clean, newUnsubscribeToken());
      res.json({ success: true, message: 'Welcome to the KAGE Clan!', total_shirts: totalShirts });
    } catch (err) { res.status(500).json({ error: 'Something went wrong.' }); }
  });

  // --- Coming soon notify-me ---
  router.post('/api/coming-soon', requireCsrf, async (req, res) => {
    try {
      const { email, category } = req.body || {};
      if (!email || typeof email !== 'string') return res.status(400).json({ error: 'Please provide a valid email address.' });
      const clean = email.trim().toLowerCase();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(clean)) return res.status(400).json({ error: 'Please provide a valid email address.' });
      const cat = typeof category === 'string' ? category.trim().toLowerCase() : '';
      const allowed = ['graphic-tees', 'compression', 'oversized', 'sale', 'kage-bear-series', 'kage-white-tiger-series', 'kage-black-panther-series', 'kage-white-fox-series', 'custom-design-it-yourself', 'custom-kage-designs', 'custom-sticker-packs'];
      if (!allowed.includes(cat)) return res.status(400).json({ error: 'Unknown category.' });
      const existing = await db.prepare('SELECT id FROM coming_soon_signups WHERE LOWER(TRIM(email)) = ? AND category = ?').get(clean, cat);
      if (existing) return res.json({ success: true, message: "You're on the list!" });
      await db.prepare('INSERT INTO coming_soon_signups (email, category) VALUES (?, ?)').run(clean, cat);
      res.json({ success: true, message: "You're on the list!" });
    } catch (err) { res.status(500).json({ error: 'Something went wrong.' }); }
  });

  // --- Health check ---
  // POST /api/admin/seed-demo — load the demo catalogue on purpose.
  // The launch products are seeded once per database (see BOOTSTRAP_KEYS in
  // server.js); if the shop deleted them, this is the deliberate way back.
  // Products already present (matched by name) are skipped, never duplicated.
  router.post('/api/admin/seed-demo', requireCsrf, requireAuth, async (req, res) => {
    try {
      const { added, skipped } = await demoProducts.seedDemoProducts(db);
      const total = await db.prepare('SELECT COUNT(*) as c FROM products').get();
      res.json({ success: true, added, skipped, products: total ? Number(total.c) : 0 });
    } catch (err) {
      console.error('seed-demo failed:', err && err.message ? err.message : err);
      res.status(500).json({ error: 'Could not load the demo products. Please try again.' });
    }
  });

  router.get('/api/health', async (req, res) => {
    try { await db.prepare('SELECT 1 as ok').get(); res.json({ status: 'ok', uptime: process.uptime(), timestamp: new Date().toISOString() }); } catch (err) { res.status(503).json({ status: 'error', error: 'Database unavailable.', uptime: process.uptime() }); }
  });

  return router;
};
