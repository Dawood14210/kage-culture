// ================================================================
// KAGE Culture — optional product options (Colors, Designs, Custom Size)
// ----------------------------------------------------------------
// Centralises parsing, validation, sanitisation, image-set resolution,
// and per-(color, size) inventory helpers so routes/products.js,
// routes/orders.js, utils/productShape.js, and utils/orderStock.js all
// enforce one exact contract.
//
// Image priority rule (deterministic):
//   1. Selected design's color_images[selectedColorId] when non-empty
//   2. Selected design's own images (front_image, back_image, extra_images) when non-empty
//   3. Selected color's images (front_image, back_image, extra_images) when non-empty
//   4. Product's base images (front_image, back_image, extra_images)
// ================================================================
const crypto = require('crypto');
const config = require('../config');

const HEX_COLOR_RE = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;
const OPTION_ID_RE = /^[a-zA-Z0-9_-]{1,32}$/;
const ALLOWED_UNITS = new Set(['in', 'cm']);

function stripControls(str) {
  return String(str == null ? '' : str).replace(/[\u0000-\u001F\u007F]/g, ' ').trim();
}

function normalizeHex(raw) {
  const s = stripControls(raw);
  if (!HEX_COLOR_RE.test(s)) return null;
  if (s.length === 4) {
    return ('#' + s[1] + s[1] + s[2] + s[2] + s[3] + s[3]).toUpperCase();
  }
  return s.toUpperCase();
}

function isAcceptableProductImageUrl(url) {
  if (typeof url !== 'string') return false;
  const u = url.trim();
  if (!u || u.length > 512) return false;
  if (/^\/uploads\/[a-zA-Z0-9._-]+$/.test(u)) return true;
  if (/^\/images\/[a-zA-Z0-9./_-]+$/.test(u) && !u.includes('..')) return true;
  if (/^https:\/\/[a-z0-9.-]*\.public\.blob\.vercel-storage\.com\/.+/i.test(u)) return true;
  return false;
}

function cleanImageField(url) {
  return isAcceptableProductImageUrl(url) ? url.trim() : null;
}

function cleanExtraImages(arr) {
  if (!Array.isArray(arr)) return [];
  const out = [];
  for (const item of arr) {
    const u = cleanImageField(item);
    if (u && out.length < config.MAX_EXTRA_IMAGES) out.push(u);
  }
  return out;
}

function ensureOptionId(raw, prefix, seen) {
  let id = stripControls(raw).replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 32);
  if (!id || !OPTION_ID_RE.test(id) || seen.has(id)) {
    do {
      id = `${prefix}_${crypto.randomBytes(4).toString('hex')}`;
    } while (seen.has(id));
  }
  seen.add(id);
  return id;
}

function parseBoolFlag(raw, fallback = false) {
  if (raw === undefined || raw === null || raw === '') return Boolean(fallback);
  if (typeof raw === 'boolean') return raw;
  if (typeof raw === 'number') return raw !== 0;
  const s = String(raw).trim().toLowerCase();
  if (s === '1' || s === 'true' || s === 'yes' || s === 'on') return true;
  if (s === '0' || s === 'false' || s === 'no' || s === 'off') return false;
  return Boolean(fallback);
}

// Parse stored colors_json safely (never throws; returns [] on legacy/corrupt data).
function parseColorsColumn(raw) {
  try {
    const parsed = typeof raw === 'string' ? JSON.parse(raw || '[]') : raw;
    if (!Array.isArray(parsed)) return [];
    const seen = new Set();
    const out = [];
    for (let i = 0; i < parsed.length && out.length < config.MAX_PRODUCT_COLORS; i++) {
      const c = parsed[i];
      if (!c || typeof c !== 'object') continue;
      const name = stripControls(c.name).slice(0, config.MAX_OPTION_NAME_LENGTH);
      const hex = normalizeHex(c.hex) || '#1A1815';
      if (!name) continue;
      const id = ensureOptionId(c.id, 'clr', seen);
      out.push({
        id,
        name,
        hex,
        front_image: cleanImageField(c.front_image),
        back_image: cleanImageField(c.back_image),
        extra_images: cleanExtraImages(c.extra_images),
        sort_order: Number.isFinite(Number(c.sort_order)) ? Math.floor(Number(c.sort_order)) : out.length
      });
    }
    return out;
  } catch (_) {
    return [];
  }
}

// Validate admin-submitted colors JSON. Returns { value: [...] } or { error }.
function parseColorsInput(raw) {
  if (raw === undefined) return { value: undefined };
  if (raw === null || raw === '') return { value: [] };
  let arr = raw;
  if (typeof raw === 'string') {
    try { arr = JSON.parse(raw); } catch (_) { return { error: 'Colors configuration must be valid JSON.' }; }
  }
  if (!Array.isArray(arr)) return { error: 'Colors must be an array.' };
  if (arr.length > config.MAX_PRODUCT_COLORS) {
    return { error: `A product can have at most ${config.MAX_PRODUCT_COLORS} colors.` };
  }
  const seenIds = new Set();
  const seenNames = new Set();
  const out = [];
  for (let i = 0; i < arr.length; i++) {
    const c = arr[i];
    if (!c || typeof c !== 'object' || Array.isArray(c)) {
      return { error: `Color #${i + 1} is invalid.` };
    }
    const name = stripControls(c.name);
    if (!name) return { error: `Enter a name for color #${i + 1}.` };
    if (name.length > config.MAX_OPTION_NAME_LENGTH) {
      return { error: `Color name "${name.slice(0, 20)}…" must be ${config.MAX_OPTION_NAME_LENGTH} characters or fewer.` };
    }
    const lowerName = name.toLowerCase();
    if (seenNames.has(lowerName)) {
      return { error: `Duplicate color name "${name}". Give each color a distinct name.` };
    }
    seenNames.add(lowerName);
    const hex = normalizeHex(c.hex);
    if (!hex) return { error: `Color "${name}" needs a valid hex swatch (e.g. #1A1815).` };
    const id = ensureOptionId(c.id, 'clr', seenIds);
    out.push({
      id,
      name,
      hex,
      front_image: cleanImageField(c.front_image),
      back_image: cleanImageField(c.back_image),
      extra_images: cleanExtraImages(c.extra_images),
      sort_order: i
    });
  }
  return { value: out };
}

function cleanColorImagesMap(rawMap, validColorIds) {
  if (!rawMap || typeof rawMap !== 'object' || Array.isArray(rawMap)) return {};
  const out = {};
  for (const [colorId, entry] of Object.entries(rawMap)) {
    if (validColorIds && !validColorIds.has(colorId)) continue;
    if (!OPTION_ID_RE.test(colorId) || !entry || typeof entry !== 'object') continue;
    const front = cleanImageField(entry.front_image);
    const back = cleanImageField(entry.back_image);
    const extras = cleanExtraImages(entry.extra_images);
    if (front || back || extras.length) {
      out[colorId] = { front_image: front, back_image: back, extra_images: extras };
    }
  }
  return out;
}

// Parse stored designs_json safely.
function parseDesignsColumn(raw) {
  try {
    const parsed = typeof raw === 'string' ? JSON.parse(raw || '[]') : raw;
    if (!Array.isArray(parsed)) return [];
    const seen = new Set();
    const out = [];
    for (let i = 0; i < parsed.length && out.length < config.MAX_PRODUCT_DESIGNS; i++) {
      const d = parsed[i];
      if (!d || typeof d !== 'object') continue;
      const name = stripControls(d.name).slice(0, config.MAX_OPTION_NAME_LENGTH);
      if (!name) continue;
      const id = ensureOptionId(d.id, 'dsn', seen);
      out.push({
        id,
        name,
        thumbnail: cleanImageField(d.thumbnail),
        front_image: cleanImageField(d.front_image),
        back_image: cleanImageField(d.back_image),
        extra_images: cleanExtraImages(d.extra_images),
        color_images: cleanColorImagesMap(d.color_images, null),
        sort_order: Number.isFinite(Number(d.sort_order)) ? Math.floor(Number(d.sort_order)) : out.length
      });
    }
    return out;
  } catch (_) {
    return [];
  }
}

// Validate admin-submitted designs JSON.
function parseDesignsInput(raw, validColors) {
  if (raw === undefined) return { value: undefined };
  if (raw === null || raw === '') return { value: [] };
  let arr = raw;
  if (typeof raw === 'string') {
    try { arr = JSON.parse(raw); } catch (_) { return { error: 'Designs configuration must be valid JSON.' }; }
  }
  if (!Array.isArray(arr)) return { error: 'Designs must be an array.' };
  if (arr.length > config.MAX_PRODUCT_DESIGNS) {
    return { error: `A product can have at most ${config.MAX_PRODUCT_DESIGNS} designs.` };
  }
  const validColorIds = Array.isArray(validColors) ? new Set(validColors.map(c => c.id)) : null;
  const seenIds = new Set();
  const seenNames = new Set();
  const out = [];
  for (let i = 0; i < arr.length; i++) {
    const d = arr[i];
    if (!d || typeof d !== 'object' || Array.isArray(d)) {
      return { error: `Design #${i + 1} is invalid.` };
    }
    const name = stripControls(d.name);
    if (!name) return { error: `Enter a name for design #${i + 1}.` };
    if (name.length > config.MAX_OPTION_NAME_LENGTH) {
      return { error: `Design name "${name.slice(0, 20)}…" must be ${config.MAX_OPTION_NAME_LENGTH} characters or fewer.` };
    }
    const lowerName = name.toLowerCase();
    if (seenNames.has(lowerName)) {
      return { error: `Duplicate design name "${name}". Give each design a distinct name.` };
    }
    seenNames.add(lowerName);
    const id = ensureOptionId(d.id, 'dsn', seenIds);
    out.push({
      id,
      name,
      thumbnail: cleanImageField(d.thumbnail),
      front_image: cleanImageField(d.front_image),
      back_image: cleanImageField(d.back_image),
      extra_images: cleanExtraImages(d.extra_images),
      color_images: cleanColorImagesMap(d.color_images, validColorIds),
      sort_order: i
    });
  }
  return { value: out };
}

// Parse stored custom_size_fields_json safely.
function parseCustomSizeFieldsColumn(raw) {
  try {
    const parsed = typeof raw === 'string' ? JSON.parse(raw || '[]') : raw;
    if (!Array.isArray(parsed)) return [];
    const seen = new Set();
    const out = [];
    for (let i = 0; i < parsed.length && out.length < config.MAX_CUSTOM_SIZE_FIELDS; i++) {
      const f = parsed[i];
      if (!f || typeof f !== 'object') continue;
      const label = stripControls(f.label).slice(0, config.MAX_FIELD_LABEL_LENGTH);
      if (!label) continue;
      const unit = ALLOWED_UNITS.has(String(f.unit || '').trim().toLowerCase()) ? String(f.unit).trim().toLowerCase() : 'in';
      const min = (f.min !== undefined && f.min !== null && f.min !== '' && Number.isFinite(Number(f.min))) ? Number(f.min) : null;
      const max = (f.max !== undefined && f.max !== null && f.max !== '' && Number.isFinite(Number(f.max))) ? Number(f.max) : null;
      const id = ensureOptionId(f.id, 'fld', seen);
      out.push({
        id,
        label,
        unit,
        min,
        max,
        required: parseBoolFlag(f.required, true),
        helper: stripControls(f.helper).slice(0, config.MAX_FIELD_HELPER_LENGTH) || null,
        sort_order: Number.isFinite(Number(f.sort_order)) ? Math.floor(Number(f.sort_order)) : out.length
      });
    }
    return out;
  } catch (_) {
    return [];
  }
}

// Validate admin-submitted custom_size_fields JSON.
function parseCustomSizeFieldsInput(raw) {
  if (raw === undefined) return { value: undefined };
  if (raw === null || raw === '') return { value: [] };
  let arr = raw;
  if (typeof raw === 'string') {
    try { arr = JSON.parse(raw); } catch (_) { return { error: 'Custom size fields must be valid JSON.' }; }
  }
  if (!Array.isArray(arr)) return { error: 'Custom size fields must be an array.' };
  if (arr.length > config.MAX_CUSTOM_SIZE_FIELDS) {
    return { error: `A product can have at most ${config.MAX_CUSTOM_SIZE_FIELDS} custom measurement fields.` };
  }
  const seenIds = new Set();
  const seenLabels = new Set();
  const out = [];
  for (let i = 0; i < arr.length; i++) {
    const f = arr[i];
    if (!f || typeof f !== 'object' || Array.isArray(f)) {
      return { error: `Measurement field #${i + 1} is invalid.` };
    }
    const label = stripControls(f.label);
    if (!label) return { error: `Enter a label for measurement field #${i + 1} (e.g. Chest, Length).` };
    if (label.length > config.MAX_FIELD_LABEL_LENGTH) {
      return { error: `Measurement label "${label.slice(0, 20)}…" must be ${config.MAX_FIELD_LABEL_LENGTH} characters or fewer.` };
    }
    const lowerLabel = label.toLowerCase();
    if (seenLabels.has(lowerLabel)) {
      return { error: `Duplicate measurement field "${label}".` };
    }
    seenLabels.add(lowerLabel);
    const rawUnit = stripControls(f.unit || 'in').toLowerCase();
    if (!ALLOWED_UNITS.has(rawUnit)) {
      return { error: `Measurement "${label}" unit must be "in" or "cm".` };
    }
    let min = null;
    if (f.min !== undefined && f.min !== null && f.min !== '') {
      const n = Number(f.min);
      if (!Number.isFinite(n) || n < 0 || n > config.MAX_CUSTOM_MEASUREMENT_VALUE) {
        return { error: `Minimum value for "${label}" must be a number between 0 and ${config.MAX_CUSTOM_MEASUREMENT_VALUE}.` };
      }
      min = Math.round(n * 100) / 100;
    }
    let max = null;
    if (f.max !== undefined && f.max !== null && f.max !== '') {
      const n = Number(f.max);
      if (!Number.isFinite(n) || n <= 0 || n > config.MAX_CUSTOM_MEASUREMENT_VALUE) {
        return { error: `Maximum value for "${label}" must be a positive number up to ${config.MAX_CUSTOM_MEASUREMENT_VALUE}.` };
      }
      max = Math.round(n * 100) / 100;
    }
    if (min !== null && max !== null && min > max) {
      return { error: `Measurement "${label}" minimum (${min}) cannot exceed maximum (${max}).` };
    }
    const helper = stripControls(f.helper);
    if (helper.length > config.MAX_FIELD_HELPER_LENGTH) {
      return { error: `Helper text for "${label}" must be ${config.MAX_FIELD_HELPER_LENGTH} characters or fewer.` };
    }
    const id = ensureOptionId(f.id, 'fld', seenIds);
    out.push({
      id,
      label,
      unit: rawUnit,
      min,
      max,
      required: parseBoolFlag(f.required, true),
      helper: helper || null,
      sort_order: i
    });
  }
  return { value: out };
}

function parseCustomSizeStockInput(raw) {
  if (raw === undefined) return { value: undefined };
  if (raw === null || raw === '') return { value: null };
  const n = Number(raw);
  if (!Number.isSafeInteger(n) || n < 0) {
    return { error: 'Custom size stock limit must be a non-negative whole number, or left empty for unlimited.' };
  }
  return { value: n };
}

// Collect every image URL referenced across colors and designs on a product.
function collectOptionImageUrls(colors, designs) {
  const urls = new Set();
  for (const c of colors || []) {
    if (c.front_image) urls.add(c.front_image);
    if (c.back_image) urls.add(c.back_image);
    for (const u of c.extra_images || []) if (u) urls.add(u);
  }
  for (const d of designs || []) {
    if (d.thumbnail) urls.add(d.thumbnail);
    if (d.front_image) urls.add(d.front_image);
    if (d.back_image) urls.add(d.back_image);
    for (const u of d.extra_images || []) if (u) urls.add(u);
    if (d.color_images && typeof d.color_images === 'object') {
      for (const entry of Object.values(d.color_images)) {
        if (!entry) continue;
        if (entry.front_image) urls.add(entry.front_image);
        if (entry.back_image) urls.add(entry.back_image);
        for (const u of entry.extra_images || []) if (u) urls.add(u);
      }
    }
  }
  return urls;
}

// Resolve the active image list for a product + optional color/design selection.
// Priority:
//   1. design.color_images[color.id] (if non-empty)
//   2. design own images (front_image, back_image, extra_images) (if non-empty)
//   3. color own images (front_image, back_image, extra_images) (if non-empty)
//   4. product base images (front_image, back_image, extra_images)
function imagesFromEntry(entry) {
  if (!entry) return [];
  return [entry.front_image, entry.back_image, ...(Array.isArray(entry.extra_images) ? entry.extra_images : [])].filter(Boolean);
}

function resolveOptionImages(product, colorIdOrName, designIdOrName) {
  const colors = Array.isArray(product.colors) ? product.colors : parseColorsColumn(product.colors_json);
  const designs = Array.isArray(product.designs) ? product.designs : parseDesignsColumn(product.designs_json);
  const color = colorIdOrName
    ? colors.find(c => c.id === colorIdOrName || c.name.toLowerCase() === String(colorIdOrName).toLowerCase())
    : null;
  const design = designIdOrName
    ? designs.find(d => d.id === designIdOrName || d.name.toLowerCase() === String(designIdOrName).toLowerCase())
    : null;

  if (design && color && design.color_images && design.color_images[color.id]) {
    const combo = imagesFromEntry(design.color_images[color.id]);
    if (combo.length) return combo;
  }
  if (design) {
    const dImgs = imagesFromEntry(design);
    if (dImgs.length) return dImgs;
  }
  if (color) {
    const cImgs = imagesFromEntry(color);
    if (cImgs.length) return cImgs;
  }
  let baseExtras = product.extra_images;
  if (typeof baseExtras === 'string') {
    try { baseExtras = JSON.parse(baseExtras || '[]'); } catch (_) { baseExtras = []; }
  }
  return imagesFromEntry({
    front_image: product.front_image,
    back_image: product.back_image,
    extra_images: Array.isArray(baseExtras) ? baseExtras : []
  });
}

// Validate customer-submitted measurements against a product's custom_size_fields.
// Accepts either `{ [fieldIdOrLabel]: value }` or `[{ id, label, value }]`.
// Returns `{ value: [{ id, label, value, unit }] }` or `{ error }`.
function validateCustomMeasurements(rawMeasurements, fields) {
  const activeFields = Array.isArray(fields) ? fields : [];
  if (!activeFields.length) {
    return { value: [] };
  }
  const byKey = new Map();
  if (Array.isArray(rawMeasurements)) {
    for (const item of rawMeasurements) {
      if (!item || typeof item !== 'object') continue;
      if (item.id) byKey.set(String(item.id), item.value);
      if (item.label) byKey.set(String(item.label).trim().toLowerCase(), item.value);
    }
  } else if (rawMeasurements && typeof rawMeasurements === 'object') {
    for (const [k, v] of Object.entries(rawMeasurements)) {
      byKey.set(String(k), v);
      byKey.set(String(k).trim().toLowerCase(), v);
    }
  }

  const out = [];
  for (const field of activeFields) {
    const rawVal = byKey.has(field.id) ? byKey.get(field.id) : byKey.get(field.label.toLowerCase());
    const strVal = rawVal === undefined || rawVal === null ? '' : String(rawVal).trim();
    if (!strVal) {
      if (field.required) {
        return { error: `Please enter ${field.label} (${field.unit}).` };
      }
      continue;
    }
    if (!/^\d+(?:\.\d{1,2})?$/.test(strVal)) {
      return { error: `${field.label} must be a valid positive number (up to 2 decimal places).` };
    }
    const num = Number(strVal);
    if (!Number.isFinite(num) || num <= 0 || num > config.MAX_CUSTOM_MEASUREMENT_VALUE) {
      return { error: `${field.label} must be between 0.1 and ${config.MAX_CUSTOM_MEASUREMENT_VALUE} ${field.unit}.` };
    }
    if (field.min !== null && field.min !== undefined && num < field.min) {
      return { error: `${field.label} must be at least ${field.min} ${field.unit}.` };
    }
    if (field.max !== null && field.max !== undefined && num > field.max) {
      return { error: `${field.label} must be at most ${field.max} ${field.unit}.` };
    }
    out.push({
      id: field.id,
      label: field.label,
      value: Math.round(num * 100) / 100,
      unit: field.unit
    });
  }
  return { value: out };
}

// Human-readable one-line summary for order emails, CSV, admin drawer, and confirmation.
function formatOrderLineSummary(it) {
  const parts = [];
  if (it.color) parts.push(`Color: ${it.color}`);
  if (it.design) parts.push(`Design: ${it.design}`);
  if (it.custom_size) {
    const mList = Array.isArray(it.measurements) && it.measurements.length
      ? ' (' + it.measurements.map(m => `${m.label}: ${m.value} ${m.unit}`).join(', ') + ')'
      : '';
    parts.push(`Custom size${mList}`);
  } else if (it.size) {
    parts.push(`Size: ${it.size}`);
  }
  return parts.join(' · ');
}

// ----------------------------------------------------------------
// Per-(color, size) inventory helpers (product_color_size_stock)
// ----------------------------------------------------------------
async function loadColorSizeStock(db, productId) {
  const rows = await db.prepare('SELECT color_id, size, stock_qty FROM product_color_size_stock WHERE product_id = ?').all(productId);
  if (!rows || !rows.length) return null;
  const map = {};
  for (const r of rows) {
    if (!map[r.color_id]) map[r.color_id] = {};
    map[r.color_id][r.size] = Number(r.stock_qty) || 0;
  }
  return map;
}

async function loadAllColorSizeStock(db) {
  const rows = await db.prepare('SELECT product_id, color_id, size, stock_qty FROM product_color_size_stock').all();
  const byProduct = new Map();
  for (const r of rows || []) {
    const pid = Number(r.product_id);
    if (!byProduct.has(pid)) byProduct.set(pid, {});
    const pMap = byProduct.get(pid);
    if (!pMap[r.color_id]) pMap[r.color_id] = {};
    pMap[r.color_id][r.size] = Number(r.stock_qty) || 0;
  }
  return byProduct;
}

// Validate admin-submitted color_size_stock: `{ [colorId]: { [size]: qty } }`.
function parseColorSizeStockInput(raw, colors, sizes) {
  if (raw === undefined || raw === null || raw === '') return { value: null };
  let obj = raw;
  if (typeof raw === 'string') {
    try { obj = JSON.parse(raw); } catch (_) { return { error: 'Per-color stock must be valid JSON.' }; }
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
    return { error: 'Per-color stock must be an object mapping each color to its size quantities.' };
  }
  const colorList = Array.isArray(colors) ? colors : [];
  if (!colorList.length) {
    return { error: 'Add at least one color before enabling per-color stock.' };
  }
  const validColorIds = new Set(colorList.map(c => c.id));
  const out = {};
  for (const color of colorList) {
    const cEntry = Object.prototype.hasOwnProperty.call(obj, color.id) ? obj[color.id] : undefined;
    if (!cEntry || typeof cEntry !== 'object' || Array.isArray(cEntry)) {
      return { error: `Enter stock quantities for color "${color.name}".` };
    }
    out[color.id] = {};
    for (const sz of sizes) {
      const qRaw = Object.prototype.hasOwnProperty.call(cEntry, sz) ? cEntry[sz] : undefined;
      if (qRaw === undefined || qRaw === null || qRaw === '') {
        return { error: `Enter a stock quantity for ${color.name} — size ${sz}.` };
      }
      const q = Number(qRaw);
      if (!Number.isSafeInteger(q) || q < 0) {
        return { error: `Stock quantity for ${color.name} (${sz}) must be a non-negative whole number.` };
      }
      out[color.id][sz] = q;
    }
    for (const k of Object.keys(cEntry)) {
      if (!sizes.includes(k)) {
        return { error: `Size ${k} is not one of this product's sizes.` };
      }
    }
  }
  for (const k of Object.keys(obj)) {
    if (!validColorIds.has(k)) {
      return { error: `Unknown color ID "${k}" in per-color stock.` };
    }
  }
  return { value: out };
}

function reconcileColorSizeStock(current, colors, sizes) {
  const next = {};
  for (const c of colors || []) {
    next[c.id] = {};
    for (const sz of sizes || []) {
      next[c.id][sz] = (current && current[c.id] && current[c.id][sz] != null) ? Number(current[c.id][sz]) : 0;
    }
  }
  return next;
}

function totalOfColorSizeStock(colorSizeStock) {
  let sum = 0;
  for (const bySize of Object.values(colorSizeStock || {})) {
    for (const q of Object.values(bySize || {})) sum += Number(q) || 0;
  }
  return sum;
}

async function syncProductColorStock(db, productId) {
  const rows = await db.prepare('SELECT stock_qty FROM product_color_size_stock WHERE product_id = ?').all(productId);
  if (!rows || !rows.length) return null;
  const total = rows.reduce((s, r) => s + (Number(r.stock_qty) || 0), 0);
  const p = await db.prepare('SELECT custom_size_enabled, custom_size_stock_qty FROM products WHERE id = ?').get(productId);
  const customAvailable = p && Number(p.custom_size_enabled) === 1 && (p.custom_size_stock_qty == null || Number(p.custom_size_stock_qty) > 0);
  await db.prepare('UPDATE products SET stock_qty = ? WHERE id = ?').run(total, productId);
  if (total <= 0 && !customAvailable) {
    await db.prepare('UPDATE products SET in_stock = 0 WHERE id = ?').run(productId);
  }
  return total;
}

async function replaceColorSizeStock(db, productId, colorSizeStock) {
  await db.prepare('DELETE FROM product_color_size_stock WHERE product_id = ?').run(productId);
  for (const [colorId, bySize] of Object.entries(colorSizeStock || {})) {
    for (const [size, qty] of Object.entries(bySize || {})) {
      await db.prepare('INSERT INTO product_color_size_stock (product_id, color_id, size, stock_qty) VALUES (?, ?, ?, ?)').run(productId, colorId, size, qty);
    }
  }
  await syncProductColorStock(db, productId);
}

async function clearColorSizeStock(db, productId) {
  await db.prepare('DELETE FROM product_color_size_stock WHERE product_id = ?').run(productId);
}

module.exports = {
  HEX_COLOR_RE,
  OPTION_ID_RE,
  ALLOWED_UNITS,
  stripControls,
  normalizeHex,
  isAcceptableProductImageUrl,
  parseBoolFlag,
  parseColorsColumn,
  parseColorsInput,
  parseDesignsColumn,
  parseDesignsInput,
  parseCustomSizeFieldsColumn,
  parseCustomSizeFieldsInput,
  parseCustomSizeStockInput,
  collectOptionImageUrls,
  resolveOptionImages,
  validateCustomMeasurements,
  formatOrderLineSummary,
  loadColorSizeStock,
  loadAllColorSizeStock,
  parseColorSizeStockInput,
  reconcileColorSizeStock,
  totalOfColorSizeStock,
  syncProductColorStock,
  replaceColorSizeStock,
  clearColorSizeStock
};
