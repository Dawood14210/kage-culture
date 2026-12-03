// ================================================================
// KAGE Culture — Review routes
// ================================================================
const express = require('express');
const crypto = require('crypto');
const path = require('path');
const multer = require('multer');
const config = require('../config');
const { requireCsrf } = require('../middleware/csrf');
const { requireAuth } = require('../middleware/auth');
const productShape = require('../utils/productShape');
const { removeImage } = require('../utils/helpers');
const { storeReviewImage, parseReviewImages } = require('../utils/reviewImage');
const { getReviewSettings, publicReviewSettings, updateReviewSettings } = require('../utils/reviewSettings');

const MAX_REVIEW_IMAGES = 3;
const MAX_REVIEW_IMAGE_BYTES = 8 * 1024 * 1024;
const ALLOWED_IMAGE_EXTENSIONS = new Set(['.jpeg', '.jpg', '.png', '.gif', '.webp']);
const ALLOWED_IMAGE_MIME_TYPES = new Set(['image/jpeg', 'image/jpg', 'image/png', 'image/gif', 'image/webp']);

const reviewImageUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_REVIEW_IMAGE_BYTES, files: MAX_REVIEW_IMAGES },
  fileFilter: (req, file, cb) => {
    const extension = path.extname(file.originalname || '').toLowerCase();
    const mime = String(file.mimetype || '').toLowerCase();
    if (ALLOWED_IMAGE_EXTENSIONS.has(extension) && ALLOWED_IMAGE_MIME_TYPES.has(mime)) {
      cb(null, true);
    } else {
      const err = new Error('Only image files (JPEG, PNG, GIF, WebP) are allowed.');
      err.status = 400;
      cb(err);
    }
  }
});

// Accept either application/json (existing clients) or multipart/form-data
// (clients attaching up to 3 photos). Non-multipart requests pass straight through.
function maybeParseReviewImages(req, res, next) {
  if (!req.is('multipart/form-data')) return next();
  reviewImageUpload.array('images', MAX_REVIEW_IMAGES)(req, res, (err) => {
    if (!err) return next();
    if (err.code === 'LIMIT_FILE_COUNT' || err.code === 'LIMIT_UNEXPECTED_FILE') {
      return res.status(400).json({ error: `You can attach up to ${MAX_REVIEW_IMAGES} photos.` });
    }
    if (err.code === 'LIMIT_FILE_SIZE') {
      return res.status(400).json({ error: 'Each photo must be under 8 MB.' });
    }
    return res.status(err.status || 400).json({ error: err.message || 'Invalid photo upload.' });
  });
}

// Reviews strictly above this rating skip moderation and publish immediately.
// Ratings are integers 1–5, so > 3.5 means 4- and 5-star reviews auto-approve.
const AUTO_APPROVE_ABOVE = config.REVIEW_AUTO_APPROVE_ABOVE;

// Per-browser token that lets a reviewer see their OWN pending review right
// away. It is a capability token (only reveals "your" pending reviews), so it
// is deliberately low-ceremony: sanitized to [A-Za-z0-9_-], max 64 chars.
function sanitizeViewerToken(raw) {
  return String(raw || '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 64);
}

module.exports = function createReviewRoutes(db) {
  const router = express.Router();
  const normPhone = (s) => String(s || '').replace(/\D/g, '').slice(-10);

  // GET public review settings (no Set-Cookie: shared-cacheable with short TTL)
  router.get('/api/reviews/settings', async (req, res) => {
    try {
      const settings = await getReviewSettings(db);
      res.setHeader('Cache-Control', 'public, max-age=0, s-maxage=10, stale-while-revalidate=30, must-revalidate');
      // Deliberately the two-key storefront contract only: the delivered
      // review-invitation flag is an admin/mail concern.
      res.json(publicReviewSettings(settings));
    } catch (err) {
      console.error('review settings read failed:', err.message);
      res.status(500).json({ error: 'Something went wrong. Please try again.' });
    }
  });

  // GET / PATCH admin review settings
  router.get('/api/admin/review-settings', requireAuth, async (req, res) => {
    try {
      res.setHeader('Cache-Control', 'no-store');
      res.json(await getReviewSettings(db));
    } catch (err) {
      console.error('admin review settings read failed:', err.message);
      res.status(500).json({ error: 'Something went wrong. Please try again.' });
    }
  });

  router.patch('/api/admin/review-settings', requireCsrf, requireAuth, async (req, res) => {
    try {
      res.setHeader('Cache-Control', 'no-store');
      const next = await updateReviewSettings(db, req.body || {});
      productShape.invalidateProductAggregates();
      res.json(next);
    } catch (err) {
      if (err && err.status === 400) return res.status(400).json({ error: err.message });
      console.error('admin review settings update failed:', err.message);
      res.status(500).json({ error: 'Something went wrong. Please try again.' });
    }
  });

  // POST submit review (public)
  router.post('/api/reviews', requireCsrf, maybeParseReviewImages, async (req, res) => {
    try {
      const settings = await getReviewSettings(db);
      if (!settings.reviews_enabled) {
        return res.status(403).json({ error: 'Customer reviews are currently disabled.' });
      }
      const { product_id, order_number, phone, rating, comment, name } = req.body || {};
      const pid = parseInt(product_id, 10); const rf = parseFloat(rating); const r = Math.round(rf);
      if (!pid || isNaN(pid)) return res.status(400).json({ error: 'Invalid product.' });
      if (isNaN(rf) || r < 1 || r > 5) return res.status(400).json({ error: 'Please select a rating from 1 to 5 stars.' });
      const prodExists = await db.prepare('SELECT id FROM products WHERE id = ?').get(pid);
      if (!prodExists) return res.status(404).json({ error: 'Product not found.' });

      const num = String(order_number || '').trim().toUpperCase();
      const ph = String(phone || '').trim();
      let verifiedOrderNumber = '';

      if (settings.reviews_require_order || num || ph) {
        if (!num || !ph) return res.status(400).json({ error: 'Order number and phone are required to verify your purchase.' });
        const order = await db.prepare('SELECT * FROM orders WHERE order_number = ?').get(num);
        if (!order || normPhone(order.phone) !== normPhone(ph)) return res.status(404).json({ error: "We couldn't find an order matching that number and phone." });
        if (order.status !== 'delivered') return res.status(403).json({ error: 'Reviews unlock once your order is delivered. Current status: ' + order.status + '.' });
        let items = []; try { items = JSON.parse(order.items_json || '[]'); } catch (e) { items = []; }
        if (!items.some(i => String(i.id) === String(pid))) return res.status(403).json({ error: "That product wasn't part of this order." });
        const dup = await db.prepare('SELECT id FROM reviews WHERE order_number = ? AND product_id = ?').get(num, pid);
        if (dup) return res.status(409).json({ error: 'You have already reviewed this product.' });
        verifiedOrderNumber = num;
      }

      const cleanComment = String(comment || '').trim().slice(0, 1000);
      const fallbackName = verifiedOrderNumber ? 'Verified Buyer' : 'Customer';
      const customerName = String(name || '').trim().slice(0, 60) || fallbackName;
      const now = new Date().toISOString().replace('T', ' ').slice(0, 19);
      // Keep the browser's existing viewer token if it sent a sane one;
      // otherwise mint a fresh one so the submitter can see their own
      // pending review immediately on this device.
      const viewerToken = sanitizeViewerToken((req.body || {}).viewer_token) || crypto.randomBytes(24).toString('hex');
      if (!verifiedOrderNumber && viewerToken) {
        const dupOpen = await db.prepare("SELECT id FROM reviews WHERE product_id = ? AND viewer_token = ? AND order_number = '' AND status != ?").get(pid, viewerToken, 'rejected');
        if (dupOpen) return res.status(409).json({ error: 'You have already reviewed this product.' });
      }

      // Store attached photos only after all validation & duplicate checks pass.
      const uploadedFiles = Array.isArray(req.files) ? req.files.slice(0, MAX_REVIEW_IMAGES) : [];
      const imageUrls = [];
      for (const file of uploadedFiles) {
        const url = await storeReviewImage(file);
        if (url) imageUrls.push(url);
      }

      // 4- and 5-star reviews (> 3.5) publish without moderation; anything
      // lower waits for admin approval but is still visible to its author.
      const autoApproved = rf > AUTO_APPROVE_ABOVE;
      const status = autoApproved ? 'approved' : 'pending';
      await db.prepare(
        'INSERT INTO reviews (product_id, order_number, customer_name, rating, comment, status, viewer_token, images_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
      ).run(pid, verifiedOrderNumber, customerName, r, cleanComment, status, viewerToken, JSON.stringify(imageUrls), now);
      productShape.invalidateProductAggregates();
      res.status(201).json({
        success: true,
        approved: autoApproved,
        viewer_token: viewerToken,
        images: imageUrls,
        message: 'Thanks for your review!'
      });
    } catch (err) {
      console.error('reviews route failed:', err.message);
      if (err && err.publicMessage) {
        return res.status(err.status || 500).json({ error: 'Could not upload photos right now. Please try again.' });
      }
      res.status(500).json({ error: 'Something went wrong. Please try again.' });
    }
  });

  // GET reviews for a product (public)
  // Everyone sees approved reviews; a reviewer holding the viewer_token that
  // was returned to them at submit time also sees their OWN pending review,
  // so it appears for them immediately (rejected reviews never surface).
  router.get('/api/reviews', async (req, res) => {
    try {
      const settings = await getReviewSettings(db);
      const pid = parseInt(req.query.product_id, 10);
      const headerToken = req.get('X-Viewer-Token');
      const legacyQueryToken = typeof req.query.viewer_token === 'string' ? req.query.viewer_token : '';
      // Accept the old query token during the client rollout, but prefer the
      // header so capability tokens do not leak into browser/proxy URL logs.
      const rawViewerToken = headerToken || legacyQueryToken;
      if (rawViewerToken) res.setHeader('Cache-Control', 'private');
      if (!settings.reviews_enabled || !pid || isNaN(pid)) return res.json([]);
      const viewer = sanitizeViewerToken(rawViewerToken);
      const rows = await db.prepare('SELECT id, customer_name, rating, comment, created_at, status, viewer_token, images_json FROM reviews WHERE product_id = ? AND status != ?').all(pid, 'rejected');
      const visible = rows.filter(rv => rv.status === 'approved' || (rv.status === 'pending' && viewer && rv.viewer_token === viewer));
      res.json(visible.map(rv => ({
        id: rv.id,
        customer_name: rv.customer_name,
        rating: rv.rating,
        comment: rv.comment,
        images: parseReviewImages(rv.images_json),
        created_at: rv.created_at,
        status: rv.status,
        is_own: rv.status !== 'approved'
      })));
    } catch (err) { console.error('reviews route failed:', err.message); res.status(500).json({ error: 'Something went wrong. Please try again.' }); }
  });

  // GET featured reviews for the home strip (public). Newest three APPROVED
  // reviews that carry a real comment — nothing invented, nothing pending or
  // rejected. When there are none (fresh stores), returns [] and the strip
  // stays hidden. Cache mirrors the other public review read.
  router.get('/api/reviews/featured', async (req, res) => {
    try {
      const settings = await getReviewSettings(db);
      if (!settings.reviews_enabled) {
        res.setHeader('Cache-Control', 'public, max-age=120, s-maxage=120');
        return res.json([]);
      }
      const rows = await db.prepare(
        `SELECT r.id, r.customer_name, r.rating, r.comment, r.created_at, r.product_id, p.name AS product_name
           FROM reviews r JOIN products p ON p.id = r.product_id
          WHERE r.status = 'approved' AND TRIM(COALESCE(r.comment, '')) != ''
          ORDER BY r.created_at DESC, r.id DESC
          LIMIT 3`
      ).all();
      res.setHeader('Cache-Control', 'public, max-age=120, s-maxage=120');
      res.json(rows.map(rv => ({
        id: rv.id,
        customer_name: rv.customer_name || 'Verified Buyer',
        rating: Number(rv.rating) || 0,
        comment: String(rv.comment || ''),
        created_at: rv.created_at,
        product_id: rv.product_id,
        product_name: rv.product_name || ''
      })));
    } catch (err) { console.error('reviews route failed:', err.message); res.status(500).json({ error: 'Something went wrong. Please try again.' }); }
  });

  // GET all reviews (admin only)
  router.get('/api/reviews/all', requireAuth, async (req, res) => {
    try {
      const rows = await db.prepare('SELECT * FROM reviews ORDER BY id DESC').all();
      res.json(rows.map(rv => ({ ...rv, images: parseReviewImages(rv.images_json) })));
    } catch (err) { console.error('reviews route failed:', err.message); res.status(500).json({ error: 'Something went wrong. Please try again.' }); }
  });

  // PATCH review status (admin only)
  router.patch('/api/reviews/:id', requireCsrf, requireAuth, async (req, res) => {
    try {
      const id = parseInt(req.params.id, 10); if (isNaN(id)) return res.status(400).json({ error: 'Invalid review ID.' });
      const { status } = req.body;
      if (!['approved', 'pending', 'rejected'].includes(status)) return res.status(400).json({ error: 'Invalid status.' });
      const existing = await db.prepare('SELECT id, status FROM reviews WHERE id = ?').get(id);
      if (!existing) return res.status(404).json({ error: 'Review not found.' });
      await db.prepare('UPDATE reviews SET status = ? WHERE id = ?').run(status, id);
      if (existing.status !== status) productShape.invalidateProductAggregates();
      res.json({ success: true });
    } catch (err) { console.error('reviews route failed:', err.message); res.status(500).json({ error: 'Something went wrong. Please try again.' }); }
  });

  // DELETE review (admin only)
  router.delete('/api/reviews/:id', requireCsrf, requireAuth, async (req, res) => {
    try {
      const id = parseInt(req.params.id, 10);
      if (isNaN(id)) return res.status(400).json({ error: 'Invalid review ID.' });
      const existing = await db.prepare('SELECT id, images_json FROM reviews WHERE id = ?').get(id);
      const result = await db.prepare('DELETE FROM reviews WHERE id = ?').run(id);
      if (existing) {
        for (const url of parseReviewImages(existing.images_json)) {
          try { await removeImage(url); } catch (e) { /* best-effort cleanup */ }
        }
      }
      if (!result || result.changes == null || Number(result.changes) > 0) productShape.invalidateProductAggregates();
      res.json({ success: true });
    } catch (err) { console.error('reviews route failed:', err.message); res.status(500).json({ error: 'Something went wrong. Please try again.' }); }
  });

  return router;
};
