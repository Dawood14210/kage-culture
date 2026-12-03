// ================================================================
// KAGE Culture — Product routes
// ================================================================
const express = require('express');
const { createHash } = require('node:crypto');
const multer = require('multer');
const path = require('path');
const config = require('../config');
const { requireCsrf } = require('../middleware/csrf');
const { requireAuth } = require('../middleware/auth');
const { persistImage, removeImage } = require('../utils/helpers');
const { persistImageVariants, readVariantMap, pruneVariantMap } = require('../utils/imageVariants');
const categoryCards = require('../utils/categoryCards');
const sizeStock = require('../utils/sizes');
const productOptions = require('../utils/productOptions');
const productShape = require('../utils/productShape');
const { CATALOG_PAGE_SIZE, buildPublicProductList, catalogEnvelope } = require('../utils/publicCatalog');

// Hash the complete public representation, including stock/review aggregates.
// Unlike timestamps alone, this also detects deletes and same-second edits.
// Express handles If-None-Match (including weak tags/lists) and GET/HEAD 304s
// in res.send(), retaining Cache-Control and ETag without sending a body.
function sendPublicProductPayload(res, data) {
  const payload = JSON.stringify(data);
  const hash = createHash('sha256').update(payload).digest('hex');
  res.setHeader('ETag', `W/"${hash}"`);
  return res.type('json').send(payload);
}

// Fabric & Care / Fit Guide are multi-line text. Browsers and undici serialise
// multipart fields with CRLF, so an admin typing Enter stores "\r\n". Normalise
// to "\n" on the way in: the storefront splits on newlines and the admin
// textarea round-trips either way, but keeping one canonical form makes the
// stored value and the API response predictable (and testable).
function cleanDetailCopy(value) {
  return String(value ?? '').replace(/\r\n?/g, '\n').trim().slice(0, 2000) || null;
}

function cleanDescriptionCopy(value) {
  return String(value ?? '').replace(/\r\n?/g, '\n').slice(0, 2000);
}

function respondToProductWriteError(err, res) {
  console.error('products route failed:', err && err.message ? err.message : err);
  if (err && err.publicMessage) {
    return res.status(err.status || 500).json({ error: err.publicMessage, code: err.code });
  }
  return res.status(500).json({ error: 'Something went wrong. Please try again.' });
}

const ALLOWED_IMAGE_EXTENSIONS = new Set(['.jpeg', '.jpg', '.png', '.gif', '.webp']);
const ALLOWED_IMAGE_MIME_TYPES = new Set(['image/jpeg', 'image/jpg', 'image/png', 'image/gif', 'image/webp']);

// Same filter as /api/upload must use — only raster image types get through.
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 8 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    const extension = path.extname(file.originalname).toLowerCase();
    if (ALLOWED_IMAGE_EXTENSIONS.has(extension) && ALLOWED_IMAGE_MIME_TYPES.has(String(file.mimetype).toLowerCase())) cb(null, true);
    else { const err = new Error('Only image files (JPEG, PNG, GIF, WebP) are allowed'); err.status = 400; cb(err); }
  }
});

module.exports = function createProductRoutes(db) {
  const router = express.Router();
  const { PRODUCT_CATEGORY_VALUES } = config;

  // Public: the homepage category cards (the admin can add, edit and remove
  // them). Reads are cheap (one list lookup + per-card overrides) and the
  // response is cached like the catalog, so a card change appears within the
  // same window as a product edit.
  router.get('/api/category-cards', async (req, res) => {
    try {
      // Public, tiny and rarely changed: a card change may take up to a minute
      // to appear, which is fine for a handful of tiles. The old 10s window plus
      // must-revalidate forced a full origin round trip on almost every page
      // view, at the far end of the request waterfall.
      res.setHeader('Cache-Control', 'public, max-age=0, s-maxage=60, stale-while-revalidate=300');
      res.json(await categoryCards.loadCategoryCards(db));
    } catch (err) {
      console.error('category cards route failed:', err && err.message ? err.message : err);
      res.status(500).json({ error: 'Something went wrong. Please try again.' });
    }
  });

  // GET all products (public)
  // Payload is built from the public allow-list in utils/productShape.js —
  // `unit_cost` (cost of goods) and the other internal columns stay out of it.
  //
  // Pagination (F21): ?page=N (1-based, otherwise 400) and ?category=<slug>
  // (graphic-tees | anime | pants | sale) return a JSON envelope
  //   { products, page, limit, total, totalPages, hasMore }
  // with CATALOG_PAGE_SIZE (24) items per page. Called with NO query
  // parameters the endpoint is exactly what it always was: the full catalog
  // as a plain array. That backwards-compatible default keeps every existing
  // consumer — including the sitemap and this shop's own tests — working
  // without changes. The Cache-Control/ETag policy is unchanged either way
  // (the cache middleware keys on the path, not the query), and the envelope
  // gets the same SHA-256 weak ETag treatment as the legacy array.
  router.get('/api/products', async (req, res) => {
    try {
      const parsed = await buildPublicProductList(db);
      const rawPage = typeof req.query.page === 'string' ? req.query.page.trim() : undefined;
      const rawCategory = typeof req.query.category === 'string' ? req.query.category.trim().toLowerCase() : undefined;
      if (rawPage === undefined && rawCategory === undefined) return sendPublicProductPayload(res, parsed);
      let page = 1;
      if (rawPage !== undefined) {
        if (!/^\d+$/.test(rawPage)) return res.status(400).json({ error: 'The page parameter must be a positive whole number.' });
        page = Math.floor(Number(rawPage));
        if (!Number.isSafeInteger(page) || page < 1) return res.status(400).json({ error: 'The page parameter must be a positive whole number.' });
      }
      let filtered = parsed;
      if (rawCategory) {
        if (PRODUCT_CATEGORY_VALUES.has(rawCategory)) {
          filtered = parsed.filter(p => p.category === rawCategory);
        } else if (rawCategory === 'sale') {
          filtered = parsed.filter(p => p.sale_price != null && Number(p.sale_price) > 0 && Number(p.sale_price) < Number(p.price));
        } else {
          return res.status(400).json({ error: `Unknown category "${rawCategory}". Use one of: ${[...PRODUCT_CATEGORY_VALUES, 'sale'].join(', ')}.` });
        }
      }
      sendPublicProductPayload(res, catalogEnvelope(filtered, page, CATALOG_PAGE_SIZE, filtered.length));
    } catch (err) { console.error('products route failed:', err.message); res.status(500).json({ error: 'Something went wrong. Please try again.' }); }
  });

  // GET single product (public)
  router.get('/api/products/:id', async (req, res) => {
    try {
      const p = await db.prepare(`SELECT ${productShape.PUBLIC_PRODUCT_SELECT} FROM products WHERE id = ?`).get(req.params.id);
      if (!p) return res.status(404).json({ error: 'Product not found' });
      const sold = await productShape.getSoldCounts(db);
      const revAgg = await productShape.loadReviewAggregates(db);
      const colorStockOn = Boolean(Number(p.colors_enabled)) && Boolean(Number(p.color_stock_enabled));
      sendPublicProductPayload(res, productShape.shapePublicProduct(p, {
        size_stock: await sizeStock.loadSizeStock(db, p.id),
        color_size_stock: colorStockOn ? await productOptions.loadColorSizeStock(db, p.id) : null,
        sold_count: sold.get(Number(p.id)) || 0,
        order_count: sold.get(Number(p.id)) || 0, // unchanged: mirrors sold_count
        ...productShape.ratingFields(revAgg.get(Number(p.id)))
      }));
    } catch (err) { console.error('products route failed:', err.message); res.status(500).json({ error: 'Something went wrong. Please try again.' }); }
  });

  // Upload product option image with 400/800/1200 WebP variants (admin only)
  router.post('/api/products/option-image', requireCsrf, requireAuth, upload.single('image'), async (req, res) => {
    try {
      if (!req.file) return res.status(400).json({ error: 'Choose an image file to upload.' });
      const saved = await persistImageVariants(req.file.buffer, req.file.originalname);
      res.json({ url: saved.url, variants: saved.variants || null });
    } catch (err) { respondToProductWriteError(err, res); }
  });

  // POST create product (admin only)
  router.post('/api/products', requireCsrf, requireAuth, upload.fields([{ name: 'front_image', maxCount: 1 }, { name: 'back_image', maxCount: 1 }, { name: 'extra_images', maxCount: config.MAX_EXTRA_IMAGES }]), async (req, res) => {
    try {
      const {
        name, category, fit, price, sale_price, description, fabric_care, fit_guide,
        sizes, in_stock, stock_qty, unit_cost, size_stock,
        colors, colors_enabled, colors_required, color_stock_enabled, color_size_stock,
        designs, designs_enabled, designs_required,
        custom_size_enabled, custom_size_stock_qty, custom_size_fields,
        option_image_variants
      } = req.body;
      const cleanName = String(name || '').trim().slice(0, 120);
      const cleanCategory = String(category || '').trim();
      if (!cleanName || !cleanCategory || price === undefined || price === '' || price === null) return res.status(400).json({ error: 'Name, category, and price are required.' });
      if (!PRODUCT_CATEGORY_VALUES.has(cleanCategory)) return res.status(400).json({ error: `Invalid category "${cleanCategory}". Choose one of: Graphic Tees, Anime Shirts, Pants.` });
      const priceVal = Number(price);
      if (!Number.isFinite(priceVal) || priceVal <= 0) return res.status(400).json({ error: 'Price must be a positive number.' });
      const salePriceVal = sale_price ? Number(sale_price) : null;
      if (salePriceVal != null && (!Number.isFinite(salePriceVal) || salePriceVal <= 0 || salePriceVal >= priceVal)) return res.status(400).json({ error: 'Sale price must be lower than the regular price.' });
      let stockQty = null;
      if (stock_qty !== undefined && stock_qty !== '' && stock_qty !== null) {
        const q = Number(stock_qty);
        if (!Number.isSafeInteger(q) || q < 0) return res.status(400).json({ error: 'Stock quantity must be a non-negative whole number.' });
        stockQty = q;
      }
      let unitCostVal = null;
      if (unit_cost !== undefined && unit_cost !== '' && unit_cost !== null) {
        const c = Number(unit_cost);
        if (!Number.isFinite(c) || c < 0) return res.status(400).json({ error: 'Unit cost must be a non-negative number.' });
        unitCostVal = c;
      }
      let sizesParsed = [...sizeStock.DEFAULT_SIZES];
      if (sizes) {
        sizesParsed = sizeStock.parseSizesInput(sizes);
        if (!sizesParsed) return res.status(400).json({ error: 'Invalid sizes format.' });
      }
      // Optional product options: Colors, Designs, Custom Size
      const colorsInput = productOptions.parseColorsInput(colors);
      if (colorsInput.error) return res.status(400).json({ error: colorsInput.error });
      const colorsList = colorsInput.value || [];
      const colorsEnabled = productOptions.parseBoolFlag(colors_enabled, false);
      if (colorsEnabled && !colorsList.length) return res.status(400).json({ error: 'Add at least one color, or turn off Colors for this product.' });
      const colorsRequired = colorsEnabled && productOptions.parseBoolFlag(colors_required, false);
      const colorStockEnabled = colorsEnabled && productOptions.parseBoolFlag(color_stock_enabled, false);

      const designsInput = productOptions.parseDesignsInput(designs, colorsList);
      if (designsInput.error) return res.status(400).json({ error: designsInput.error });
      const designsList = designsInput.value || [];
      const designsEnabled = productOptions.parseBoolFlag(designs_enabled, false);
      if (designsEnabled && !designsList.length) return res.status(400).json({ error: 'Add at least one design, or turn off Designs for this product.' });
      const designsRequired = designsEnabled && productOptions.parseBoolFlag(designs_required, false);

      const customSizeEnabled = productOptions.parseBoolFlag(custom_size_enabled, false);
      const customStockInput = productOptions.parseCustomSizeStockInput(custom_size_stock_qty);
      if (customStockInput.error) return res.status(400).json({ error: customStockInput.error });
      const customSizeStockQty = customStockInput.value !== undefined ? customStockInput.value : null;
      const customFieldsInput = productOptions.parseCustomSizeFieldsInput(custom_size_fields);
      if (customFieldsInput.error) return res.status(400).json({ error: customFieldsInput.error });
      const customFieldsList = customFieldsInput.value || [];

      // Per-(color, size) stock vs per-size stock
      let colorSizeStockVal = null;
      let sizeStockVal = null;
      if (colorStockEnabled) {
        const cssInput = productOptions.parseColorSizeStockInput(color_size_stock, colorsList, sizesParsed);
        if (cssInput.error) return res.status(400).json({ error: cssInput.error });
        colorSizeStockVal = cssInput.value || productOptions.reconcileColorSizeStock(null, colorsList, sizesParsed);
        stockQty = productOptions.totalOfColorSizeStock(colorSizeStockVal);
      } else {
        const sizeStockInput = sizeStock.parseSizeStockInput(size_stock, sizesParsed);
        if (sizeStockInput.error) return res.status(400).json({ error: sizeStockInput.error });
        sizeStockVal = sizeStockInput.value;
        if (sizeStockVal) stockQty = sizeStock.totalOf(sizeStockVal);
      }

      // Persist images only AFTER the body validates, so a 400 never orphans uploads.
      // F7: best-effort 400/800/1200 WebP derivatives; failures keep the original only.
      const imageVariants = readVariantMap(option_image_variants);
      const frontUpload = req.files?.front_image?.[0] ? await persistImageVariants(req.files.front_image[0].buffer, req.files.front_image[0].originalname) : null;
      const backUpload = req.files?.back_image?.[0] ? await persistImageVariants(req.files.back_image[0].buffer, req.files.back_image[0].originalname) : null;
      const frontImage = frontUpload ? frontUpload.url : null;
      const backImage = backUpload ? backUpload.url : null;
      if (frontUpload?.variants) imageVariants[frontImage] = frontUpload.variants;
      if (backUpload?.variants) imageVariants[backImage] = backUpload.variants;
      const extraImages = []; if (req.files?.extra_images) { for (const f of req.files.extra_images) { const saved = await persistImageVariants(f.buffer, f.originalname); extraImages.push(saved.url); if (saved.variants) imageVariants[saved.url] = saved.variants; } }
      const onSale = salePriceVal != null ? 1 : 0;
      const requestedInStock = in_stock !== undefined ? (in_stock === 'true' || in_stock === true ? 1 : 0) : 1;
      const customAvailable = customSizeEnabled && (customSizeStockQty == null || customSizeStockQty > 0);
      const inStock = (stockQty === 0 && !customAvailable) ? 0 : requestedInStock;
      // Honor an admin-entered unit cost (previously this field was silently
      // discarded on create and replaced with a 55% estimate); estimate only
      // when none was provided.
      const estCost = unitCostVal != null ? unitCostVal : Math.max(50, Math.round(priceVal * 0.55));
      // Detail-tab copy: one bullet per line, capped so a paste-bomb cannot
      // bloat the row. Empty stays NULL so the storefront can fall back.
      const cleanFabric = cleanDetailCopy(fabric_care);
      const cleanFitGuide = cleanDetailCopy(fit_guide);
      const result = await db.prepare('INSERT INTO products (name, category, fit, price, sale_price, on_sale, description, fabric_care, fit_guide, sizes, front_image, back_image, extra_images, in_stock, unit_cost, stock_qty, image_variants, colors_json, colors_enabled, colors_required, color_stock_enabled, designs_json, designs_enabled, designs_required, custom_size_enabled, custom_size_stock_qty, custom_size_fields_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').run(cleanName, cleanCategory, String(fit || '').trim().slice(0, 60), priceVal, salePriceVal, onSale, cleanDescriptionCopy(description), cleanFabric, cleanFitGuide, JSON.stringify(sizesParsed), frontImage, backImage, JSON.stringify(extraImages), inStock, estCost, stockQty, JSON.stringify(imageVariants), JSON.stringify(colorsList), colorsEnabled ? 1 : 0, colorsRequired ? 1 : 0, colorStockEnabled ? 1 : 0, JSON.stringify(designsList), designsEnabled ? 1 : 0, designsRequired ? 1 : 0, customSizeEnabled ? 1 : 0, customSizeStockQty, JSON.stringify(customFieldsList));
      productShape.invalidateProductAggregates();
      if (colorStockEnabled && colorSizeStockVal) {
        await productOptions.replaceColorSizeStock(db, result.lastInsertRowid, colorSizeStockVal);
      } else if (sizeStockVal) {
        await sizeStock.replaceSizeStock(db, result.lastInsertRowid, sizeStockVal);
      }
      const product = await db.prepare(`SELECT ${productShape.ADMIN_PRODUCT_SELECT} FROM products WHERE id = ?`).get(result.lastInsertRowid);
      // Admin-only route (requireAuth + requireCsrf): returns the full shape so
      // the panel keeps unit_cost for the edit form and the P&L.
      res.status(201).json(productShape.shapeAdminProduct(product, {
        size_stock: await sizeStock.loadSizeStock(db, product.id),
        color_size_stock: await productOptions.loadColorSizeStock(db, product.id)
      }));
    } catch (err) { respondToProductWriteError(err, res); }
  });

  // PUT update product (admin only)
  router.put('/api/products/:id', requireCsrf, requireAuth, upload.fields([{ name: 'front_image', maxCount: 1 }, { name: 'back_image', maxCount: 1 }, { name: 'extra_images', maxCount: config.MAX_EXTRA_IMAGES }]), async (req, res) => {
    try {
      const existing = await db.prepare('SELECT * FROM products WHERE id = ?').get(req.params.id);
      if (!existing) return res.status(404).json({ error: 'Product not found' });
      const {
        name, category, fit, price, sale_price, description, fabric_care, fit_guide,
        sizes, in_stock, unit_cost, stock_qty, remove_front, remove_back, remove_extra, size_stock,
        colors, colors_enabled, colors_required, color_stock_enabled, color_size_stock,
        designs, designs_enabled, designs_required,
        custom_size_enabled, custom_size_stock_qty, custom_size_fields,
        option_image_variants
      } = req.body;
      // Optional JSON array of existing extra-image URLs to delete (the admin
      // form sends it when a gallery photo is removed while editing).
      let removeExtraUrls = [];
      if (remove_extra !== undefined && remove_extra !== null && remove_extra !== '') {
        try { removeExtraUrls = JSON.parse(remove_extra); } catch (e) { return res.status(400).json({ error: 'Invalid extra-image removal list.' }); }
        if (!Array.isArray(removeExtraUrls) || removeExtraUrls.some(u => typeof u !== 'string' || !u.trim())) return res.status(400).json({ error: 'Invalid extra-image removal list.' });
      }
      // Validate the body BEFORE touching files: a rejected request must not
      // delete the existing images or orphan freshly uploaded ones.
      const finalName = name !== undefined && String(name).trim() ? String(name).trim().slice(0, 120) : existing.name;
      let finalCategory = existing.category;
      if (category !== undefined && category !== null && String(category).trim() !== '') {
        const proposed = String(category).trim();
        if (!PRODUCT_CATEGORY_VALUES.has(proposed)) return res.status(400).json({ error: `Invalid category "${proposed}". Choose one of: Graphic Tees, Anime Shirts, Pants.` });
        finalCategory = proposed;
      }
      const finalFit = fit !== undefined && fit !== null ? String(fit).trim().slice(0, 60) : existing.fit;
      const finalDesc = description !== undefined && description !== null ? cleanDescriptionCopy(description) : existing.description;
      // Undefined keeps what is stored; an explicit empty string clears it
      // (which restores the storefront's generic tab copy).
      const finalFabric = fabric_care !== undefined && fabric_care !== null ? cleanDetailCopy(fabric_care) : existing.fabric_care;
      const finalFitGuide = fit_guide !== undefined && fit_guide !== null ? cleanDetailCopy(fit_guide) : existing.fit_guide;
      let finalPrice = existing.price;
      if (price !== undefined) {
        const pv = Number(price);
        if (!Number.isFinite(pv) || pv <= 0) return res.status(400).json({ error: 'Price must be a positive number.' });
        finalPrice = pv;
      }
      const salePriceVal = sale_price === undefined ? existing.sale_price : (sale_price === '' || sale_price === null ? null : Number(sale_price));
      if (salePriceVal != null && (!Number.isFinite(salePriceVal) || salePriceVal >= finalPrice || salePriceVal <= 0)) return res.status(400).json({ error: 'Sale price must be lower than the regular price.' });
      const onSale = salePriceVal != null && salePriceVal > 0 ? 1 : 0;
      let finalUnitCost = existing.unit_cost;
      if (unit_cost !== undefined && unit_cost !== '' && unit_cost !== null) {
        const c = Number(unit_cost);
        if (!Number.isFinite(c) || c < 0) return res.status(400).json({ error: 'Unit cost must be a non-negative number.' });
        finalUnitCost = c;
      }
      let finalStockQty = existing.stock_qty;
      if (stock_qty !== undefined && stock_qty !== '' && stock_qty !== null) {
        const q = Number(stock_qty);
        if (!Number.isSafeInteger(q) || q < 0) return res.status(400).json({ error: 'Stock quantity must be a non-negative whole number.' });
        finalStockQty = q;
      }
      let finalInStock = in_stock !== undefined ? (in_stock === 'true' || in_stock === true ? 1 : 0) : existing.in_stock;
      let sizesParsed;
      if (sizes !== undefined) {
        sizesParsed = sizeStock.parseSizesInput(sizes);
        if (!sizesParsed) return res.status(400).json({ error: 'Invalid sizes format.' });
      } else {
        sizesParsed = sizeStock.parseSizeColumn(existing.sizes);
      }

      // Optional product options: Colors, Designs, Custom Size (preserve existing when omitted)
      const existingColors = productOptions.parseColorsColumn(existing.colors_json);
      const colorsInput = productOptions.parseColorsInput(colors);
      if (colorsInput.error) return res.status(400).json({ error: colorsInput.error });
      const finalColors = colorsInput.value !== undefined ? colorsInput.value : existingColors;
      const finalColorsEnabled = colors_enabled !== undefined
        ? productOptions.parseBoolFlag(colors_enabled, false)
        : Boolean(Number(existing.colors_enabled));
      if (finalColorsEnabled && !finalColors.length) {
        return res.status(400).json({ error: 'Add at least one color, or turn off Colors for this product.' });
      }
      const finalColorsRequired = finalColorsEnabled && (colors_required !== undefined
        ? productOptions.parseBoolFlag(colors_required, false)
        : Boolean(Number(existing.colors_required)));
      const finalColorStockEnabled = finalColorsEnabled && (color_stock_enabled !== undefined
        ? productOptions.parseBoolFlag(color_stock_enabled, false)
        : Boolean(Number(existing.color_stock_enabled)));

      const existingDesigns = productOptions.parseDesignsColumn(existing.designs_json);
      const designsInput = productOptions.parseDesignsInput(designs, finalColors);
      if (designsInput.error) return res.status(400).json({ error: designsInput.error });
      const finalDesigns = designsInput.value !== undefined ? designsInput.value : existingDesigns;
      const finalDesignsEnabled = designs_enabled !== undefined
        ? productOptions.parseBoolFlag(designs_enabled, false)
        : Boolean(Number(existing.designs_enabled));
      if (finalDesignsEnabled && !finalDesigns.length) {
        return res.status(400).json({ error: 'Add at least one design, or turn off Designs for this product.' });
      }
      const finalDesignsRequired = finalDesignsEnabled && (designs_required !== undefined
        ? productOptions.parseBoolFlag(designs_required, false)
        : Boolean(Number(existing.designs_required)));

      const finalCustomSizeEnabled = custom_size_enabled !== undefined
        ? productOptions.parseBoolFlag(custom_size_enabled, false)
        : Boolean(Number(existing.custom_size_enabled));
      const customStockInput = productOptions.parseCustomSizeStockInput(custom_size_stock_qty);
      if (customStockInput.error) return res.status(400).json({ error: customStockInput.error });
      const finalCustomSizeStockQty = customStockInput.value !== undefined
        ? customStockInput.value
        : (existing.custom_size_stock_qty != null && existing.custom_size_stock_qty !== '' ? Number(existing.custom_size_stock_qty) : null);
      const existingCustomFields = productOptions.parseCustomSizeFieldsColumn(existing.custom_size_fields_json);
      const customFieldsInput = productOptions.parseCustomSizeFieldsInput(custom_size_fields);
      if (customFieldsInput.error) return res.status(400).json({ error: customFieldsInput.error });
      const finalCustomFields = customFieldsInput.value !== undefined ? customFieldsInput.value : existingCustomFields;

      // Stock plan for this save:
      //  * color_stock_enabled    -> replace/reconcile per-(color, size) rows
      //  * size_stock given       -> replace each size's quantity (every size required)
      //  * already tracked per size -> keep each kept size's quantity, new sizes start at 0
      //  * otherwise               -> legacy shared pool (finalStockQty above)
      const existingColorStock = await productOptions.loadColorSizeStock(db, existing.id);
      const existingSizeStock = await sizeStock.loadSizeStock(db, existing.id);
      let nextColorSizeStock = null;
      let nextSizeStock = null;
      if (finalColorStockEnabled) {
        const cssInput = productOptions.parseColorSizeStockInput(color_size_stock, finalColors, sizesParsed);
        if (cssInput.error) return res.status(400).json({ error: cssInput.error });
        nextColorSizeStock = cssInput.value || productOptions.reconcileColorSizeStock(existingColorStock, finalColors, sizesParsed);
        finalStockQty = productOptions.totalOfColorSizeStock(nextColorSizeStock);
      } else {
        const sizeStockInput = sizeStock.parseSizeStockInput(size_stock, sizesParsed);
        if (sizeStockInput.error) return res.status(400).json({ error: sizeStockInput.error });
        nextSizeStock = sizeStockInput.value;
        if (!nextSizeStock && existingSizeStock) {
          if (stock_qty !== undefined && stock_qty !== '' && stock_qty !== null) return res.status(400).json({ error: 'This product tracks stock per size. Enter a quantity for each size.' });
          nextSizeStock = sizeStock.reconcileSizeStock(existingSizeStock, sizesParsed);
        }
        if (nextSizeStock) finalStockQty = sizeStock.totalOf(nextSizeStock);
      }
      const customAvailable = finalCustomSizeEnabled && (finalCustomSizeStockQty == null || finalCustomSizeStockQty > 0);
      // Restocking a depleted product through the edit form must clear the
      // automatic sold-out flag. Preserve a manual pause when existing stock
      // was positive, and always honor an explicit in_stock choice.
      if (in_stock === undefined && existing.stock_qty != null && Number(existing.stock_qty) <= 0
          && (finalStockQty > 0 || customAvailable)) finalInStock = 1;
      let frontImage = existing.front_image ?? null; let backImage = existing.back_image ?? null;
      // F7: merge the existing variant map with any freshly generated ones;
      // drop entries whose original went away.
      const imageVariants = Object.assign(readVariantMap(existing.image_variants), readVariantMap(option_image_variants));
      if (req.files?.front_image?.[0]) { const saved = await persistImageVariants(req.files.front_image[0].buffer, req.files.front_image[0].originalname); if (existing.front_image) { await removeImage(existing.front_image); pruneVariantMap(imageVariants, [existing.front_image]); } frontImage = saved.url; if (saved.variants) imageVariants[frontImage] = saved.variants; } else if (remove_front === 'true') { if (existing.front_image) { await removeImage(existing.front_image); pruneVariantMap(imageVariants, [existing.front_image]); } frontImage = null; }
      if (req.files?.back_image?.[0]) { const saved = await persistImageVariants(req.files.back_image[0].buffer, req.files.back_image[0].originalname); if (existing.back_image) { await removeImage(existing.back_image); pruneVariantMap(imageVariants, [existing.back_image]); } backImage = saved.url; if (saved.variants) imageVariants[backImage] = saved.variants; } else if (remove_back === 'true') { if (existing.back_image) { await removeImage(existing.back_image); pruneVariantMap(imageVariants, [existing.back_image]); } backImage = null; }
      let extraImages = []; try { extraImages = JSON.parse(existing.extra_images || '[]'); } catch (e) { extraImages = []; }
      // Drop any gallery photos the admin removed; ignore URLs that don't
      // belong to this product so a stale form can't delete other files.
      const removedExtras = extraImages.filter(u => u && removeExtraUrls.includes(u));
      extraImages = extraImages.filter(u => !u || !removeExtraUrls.includes(u));
      pruneVariantMap(imageVariants, removedExtras);
      // Enforce the gallery cap BEFORE persisting anything, so a rejected
      // request neither orphans uploads nor deletes kept images. Only checked
      // when new photos arrive, so legacy products already over the cap can
      // still be edited (and trimmed back down).
      const incomingExtras = req.files?.extra_images?.length || 0;
      if (incomingExtras && extraImages.length + incomingExtras > config.MAX_EXTRA_IMAGES) {
        return res.status(400).json({ error: `A product can have at most ${config.MAX_EXTRA_IMAGES} extra photos.` });
      }
      if (req.files?.extra_images) { for (const f of req.files.extra_images) { const saved = await persistImageVariants(f.buffer, f.originalname); extraImages.push(saved.url); if (saved.variants) imageVariants[saved.url] = saved.variants; } }
      for (const url of removedExtras) { try { await removeImage(url); } catch (err) { console.error('extra image cleanup failed:', err && err.message ? err.message : err); } }

      // Prune variant map entries for any option images removed on this save
      const oldOptionUrls = productOptions.collectOptionImageUrls(existingColors, existingDesigns);
      const newOptionUrls = productOptions.collectOptionImageUrls(finalColors, finalDesigns);
      const keptProductUrls = new Set([frontImage, backImage, ...extraImages, ...newOptionUrls].filter(Boolean));
      const removedOptionUrls = [...oldOptionUrls].filter(u => !keptProductUrls.has(u));
      if (removedOptionUrls.length) {
        pruneVariantMap(imageVariants, removedOptionUrls);
        for (const url of removedOptionUrls) {
          try { await removeImage(url); } catch (err) { console.error('option image cleanup failed:', err && err.message ? err.message : err); }
        }
      }

      const now = new Date().toISOString().replace('T', ' ').slice(0, 19);
      await db.prepare('UPDATE products SET name=?, category=?, fit=?, price=?, sale_price=?, on_sale=?, description=?, fabric_care=?, fit_guide=?, sizes=?, front_image=?, back_image=?, extra_images=?, in_stock=?, unit_cost=?, stock_qty=?, image_variants=?, colors_json=?, colors_enabled=?, colors_required=?, color_stock_enabled=?, designs_json=?, designs_enabled=?, designs_required=?, custom_size_enabled=?, custom_size_stock_qty=?, custom_size_fields_json=?, updated_at=? WHERE id=?').run(finalName, finalCategory, finalFit, finalPrice, salePriceVal, onSale, finalDesc, finalFabric, finalFitGuide, JSON.stringify(sizesParsed), frontImage, backImage, JSON.stringify(extraImages), (finalStockQty === 0 && !customAvailable) ? 0 : finalInStock, finalUnitCost, finalStockQty, JSON.stringify(imageVariants), JSON.stringify(finalColors), finalColorsEnabled ? 1 : 0, finalColorsRequired ? 1 : 0, finalColorStockEnabled ? 1 : 0, JSON.stringify(finalDesigns), finalDesignsEnabled ? 1 : 0, finalDesignsRequired ? 1 : 0, finalCustomSizeEnabled ? 1 : 0, finalCustomSizeStockQty, JSON.stringify(finalCustomFields), now, req.params.id);
      if (finalColorStockEnabled && nextColorSizeStock) {
        await productOptions.replaceColorSizeStock(db, existing.id, nextColorSizeStock);
      } else {
        if (existingColorStock) await productOptions.clearColorSizeStock(db, existing.id);
        if (nextSizeStock) await sizeStock.replaceSizeStock(db, existing.id, nextSizeStock);
      }
      productShape.invalidateProductAggregates();
      const updated = await db.prepare(`SELECT ${productShape.ADMIN_PRODUCT_SELECT} FROM products WHERE id = ?`).get(req.params.id);
      res.json(productShape.shapeAdminProduct(updated, {
        size_stock: await sizeStock.loadSizeStock(db, existing.id),
        color_size_stock: await productOptions.loadColorSizeStock(db, existing.id)
      }));
    } catch (err) { respondToProductWriteError(err, res); }
  });

  // DELETE a selected batch of products (admin only)
  // Kept before /:id so Express doesn't treat "batch" as a product ID.
  router.delete('/api/products/batch', requireCsrf, requireAuth, async (req, res) => {
    try {
      const rawIds = req.body && req.body.ids;
      if (!Array.isArray(rawIds) || rawIds.length === 0) return res.status(400).json({ error: 'Select at least one product to delete.' });
      if (rawIds.length > config.MAX_BATCH_PRODUCT_DELETE) return res.status(400).json({ error: `You can delete up to ${config.MAX_BATCH_PRODUCT_DELETE} products at a time.` });
      const ids = [...new Set(rawIds.map(value => typeof value === 'string' && value.trim() ? Number(value) : value))];
      if (ids.some(id => !Number.isSafeInteger(id) || id <= 0)) return res.status(400).json({ error: 'Product IDs must be positive whole numbers.' });

      const productsToDelete = [];
      for (const id of ids) {
        const product = await db.prepare('SELECT * FROM products WHERE id = ?').get(id);
        if (product) productsToDelete.push(product);
      }
      if (productsToDelete.length !== ids.length) return res.status(409).json({ error: 'Some selected products no longer exist. Refresh the list and try again.' });

      const deletedIds = [];
      for (const product of productsToDelete) {
        await db.prepare('DELETE FROM product_size_stock WHERE product_id = ?').run(product.id);
        await db.prepare('DELETE FROM product_color_size_stock WHERE product_id = ?').run(product.id);
        const result = await db.prepare('DELETE FROM products WHERE id = ?').run(product.id);
        if (result && result.changes != null && Number(result.changes) === 0) continue;
        deletedIds.push(Number(product.id));
      }
      if (deletedIds.length) productShape.invalidateProductAggregates();

      // Product rows are removed first; image cleanup is best-effort so a Blob
      // outage cannot leave deleted products stuck in the admin list.
      const imagesToClean = new Set();
      for (const product of productsToDelete) {
        if (!deletedIds.includes(Number(product.id))) continue;
        if (product.front_image) imagesToClean.add(product.front_image);
        if (product.back_image) imagesToClean.add(product.back_image);
        try {
          const extras = JSON.parse(product.extra_images || '[]');
          if (Array.isArray(extras)) extras.forEach(image => { if (image) imagesToClean.add(image); });
        } catch (_) {}
        const optUrls = productOptions.collectOptionImageUrls(
          productOptions.parseColorsColumn(product.colors_json),
          productOptions.parseDesignsColumn(product.designs_json)
        );
        for (const u of optUrls) imagesToClean.add(u);
      }
      for (const image of imagesToClean) {
        try { await removeImage(image); }
        catch (err) { console.error('batch product image cleanup failed:', err && err.message ? err.message : err); }
      }

      if (deletedIds.length !== ids.length) return res.status(409).json({ error: 'Some selected products were deleted by another request. Refresh the list and try again.', deletedIds });
      res.json({ success: true, deletedCount: deletedIds.length, deletedIds });
    } catch (err) {
      console.error('batch product delete failed:', err && err.message ? err.message : err);
      res.status(500).json({ error: 'Something went wrong deleting the selected products. Please try again.' });
    }
  });

  // DELETE product (admin only)
  router.delete('/api/products/:id', requireCsrf, requireAuth, async (req, res) => {
    try {
      const existing = await db.prepare('SELECT * FROM products WHERE id = ?').get(req.params.id);
      if (!existing) return res.status(404).json({ error: 'Product not found' });
      if (existing.front_image) await removeImage(existing.front_image); if (existing.back_image) await removeImage(existing.back_image);
      let extraImages = []; try { extraImages = JSON.parse(existing.extra_images || '[]'); } catch (e) { extraImages = []; }
      for (const img of extraImages) await removeImage(img);
      const optUrls = productOptions.collectOptionImageUrls(
        productOptions.parseColorsColumn(existing.colors_json),
        productOptions.parseDesignsColumn(existing.designs_json)
      );
      for (const img of optUrls) {
        try { await removeImage(img); } catch (_) {}
      }
      await db.prepare('DELETE FROM product_size_stock WHERE product_id = ?').run(req.params.id);
      await db.prepare('DELETE FROM product_color_size_stock WHERE product_id = ?').run(req.params.id);
      await db.prepare('DELETE FROM products WHERE id = ?').run(req.params.id);
      productShape.invalidateProductAggregates();
      res.json({ success: true });
    } catch (err) { console.error('products route failed:', err.message); res.status(500).json({ error: 'Something went wrong. Please try again.' }); }
  });

  // PATCH toggle stock (admin only)
  router.patch('/api/products/:id/stock', requireCsrf, requireAuth, async (req, res) => {
    try {
      const existing = await db.prepare('SELECT * FROM products WHERE id = ?').get(req.params.id);
      if (!existing) return res.status(404).json({ error: 'Product not found' });
      const newStock = existing.in_stock ? 0 : 1;
      const customAvail = Boolean(Number(existing.custom_size_enabled)) && (existing.custom_size_stock_qty == null || Number(existing.custom_size_stock_qty) > 0);
      if (newStock && existing.stock_qty != null && Number(existing.stock_qty) <= 0 && !customAvail) return res.status(400).json({ error: 'Restock this product before marking it in stock.' });
      await db.prepare('UPDATE products SET in_stock = ? WHERE id = ?').run(newStock, req.params.id);
      productShape.invalidateProductAggregates();
      res.json({ success: true, in_stock: Boolean(newStock) });
    } catch (err) { console.error('products route failed:', err.message); res.status(500).json({ error: 'Something went wrong. Please try again.' }); }
  });

  // PATCH quick-update stock quantity (admin only)
  router.patch('/api/products/:id/stock-qty', requireCsrf, requireAuth, async (req, res) => {
    try {
      const id = parseInt(req.params.id, 10); if (isNaN(id)) return res.status(400).json({ error: 'Invalid product ID' });
      const existing = await db.prepare('SELECT * FROM products WHERE id = ?').get(id);
      if (!existing) return res.status(404).json({ error: 'Product not found' });
      const { stock_qty } = req.body;
      const parsedQty = Number(stock_qty);
      if (stock_qty == null || stock_qty === '' || !Number.isSafeInteger(parsedQty) || parsedQty < 0) return res.status(400).json({ error: 'Stock quantity must be a non-negative whole number.' });
      const qty = parsedQty;
      if (Boolean(Number(existing.colors_enabled)) && Boolean(Number(existing.color_stock_enabled))) {
        return res.status(400).json({ error: 'This product tracks stock per color and size. Edit the product to update each color.' });
      }
      const perSize = await sizeStock.loadSizeStock(db, id);
      if (perSize) {
        // A single total cannot be split across several sizes; those are edited per size.
        const sizes = sizeStock.parseSizeColumn(existing.sizes);
        if (sizes.length !== 1) return res.status(400).json({ error: 'This product tracks stock per size. Edit the product to set each size.' });
        await sizeStock.replaceSizeStock(db, id, { [sizes[0]]: qty });
        await db.prepare('UPDATE products SET in_stock = ? WHERE id = ?').run(qty > 0 ? 1 : 0, id);
        productShape.invalidateProductAggregates();
        const tracked = await db.prepare('SELECT stock_qty, in_stock FROM products WHERE id = ?').get(id);
        return res.json({ success: true, stock_qty: Number(tracked.stock_qty), in_stock: Boolean(tracked.in_stock) });
      }
      await db.prepare('UPDATE products SET stock_qty = ?, in_stock = ? WHERE id = ?').run(qty, qty > 0 ? 1 : 0, id);
      productShape.invalidateProductAggregates();
      const updated = await db.prepare('SELECT * FROM products WHERE id = ?').get(id);
      res.json({ success: true, stock_qty: updated.stock_qty, in_stock: Boolean(updated.in_stock) });
    } catch (err) { console.error('products route failed:', err.message); res.status(500).json({ error: 'Something went wrong. Please try again.' }); }
  });

  return router;
};
