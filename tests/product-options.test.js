// ================================================================
// KAGE Culture — Product Options (Colors, Designs, Custom Size) E2E + UI tests
// Run: node tests/product-options.test.js
// ================================================================
process.env.NODE_ENV = process.env.NODE_ENV || 'test';
process.env.ALLOW_ADMIN_SETUP = 'true';
process.env.SESSION_SECRET = process.env.SESSION_SECRET || 'product-options-test-secret-0123456789';
process.env.SITE_URL = 'https://shop.kage.test';
require('../config').RATE_LIMIT_GLOBAL = 1000;
require('../config').RATE_LIMIT_STRICT = 1000;
require('../config').RATE_LIMIT_ORDERS = 1000;

const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const sharp = require('sharp');
const { launchChromium, waitForCatalog } = require('./fixtures/chromium');

delete require.cache[require.resolve('../database.js')];
const { app, ensureReady } = require('../server.js');
const { whenEmailsSettle } = require('../utils/email');
const { resolveOptionImages, validateCustomMeasurements } = require('../utils/productOptions');

let PORT = 0;
let server;
let adminCookie = '';
const uploadedDiskFiles = [];
const failures = [];

async function check(name, fn) {
  try {
    await fn();
    console.log(`  ✅ ${name}`);
  } catch (err) {
    failures.push({ name, err });
    console.error(`  ❌ ${name}: ${err.message}`);
  }
}

function request(method, reqPath, { body, headers } = {}) {
  return new Promise((resolve, reject) => {
    const payload = body ? JSON.stringify(body) : null;
    const req = http.request(
      {
        host: '127.0.0.1',
        port: PORT,
        method,
        path: reqPath,
        headers: {
          ...(payload ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } : {}),
          ...(headers || {})
        }
      },
      (res) => {
        let data = '';
        res.on('data', (c) => (data += c));
        res.on('end', () => {
          let json = null;
          try { json = JSON.parse(data); } catch (_) { /* non-JSON */ }
          resolve({ status: res.statusCode, headers: res.headers, json, text: data });
        });
      }
    );
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

function cookieHeader(res) {
  const sc = res.headers['set-cookie'] || [];
  return sc.map((c) => c.split(';')[0]).join('; ');
}

async function getCsrf() {
  const res = await request('GET', '/api/csrf');
  const csrfPair = (res.headers['set-cookie'] || []).map((c) => c.split(';')[0]).find((c) => c.startsWith('kage.csrf=')) || '';
  return { token: res.json.token, cookie: csrfPair };
}

async function makePngBuffer(rgb = { r: 30, g: 30, b: 30 }) {
  return sharp({
    create: { width: 800, height: 1000, channels: 3, background: rgb }
  }).png().toBuffer();
}

function trackDiskUrl(url) {
  if (typeof url === 'string' && url.startsWith('/uploads/')) {
    uploadedDiskFiles.push(path.join(__dirname, '..', url));
  }
}

async function run() {
  await ensureReady();
  server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  PORT = server.address().port;
  console.log(`\nProduct Options test server on :${PORT}\n`);

  // Bootstrap admin
  await request('POST', '/api/admin/setup', {
    body: { email: 'opt-admin@kage.test', password: 'supersecret-options-admin-1' }
  });
  const loginRes = await request('POST', '/api/admin/login', {
    body: { email: 'opt-admin@kage.test', password: 'supersecret-options-admin-1' }
  });
  assert.equal(loginRes.status, 200);
  adminCookie = cookieHeader(loginRes);

  // ------------------------------------------------------------------
  // 1. Unit tests for deterministic image resolution & measurements
  // ------------------------------------------------------------------
  console.log('1. Option helpers:');
  await check('resolveOptionImages follows 4-tier fallback (combo -> design -> color -> base)', async () => {
    const prod = {
      front_image: '/images/products/base-f.webp',
      back_image: '/images/products/base-b.webp',
      extra_images: ['/images/products/base-e1.webp'],
      colors_enabled: true,
      colors: [
        { id: 'c_blk', name: 'Black', hex: '#111111', front_image: '/images/products/blk-f.webp', back_image: null, extra_images: [] },
        { id: 'c_sand', name: 'Sand', hex: '#D6CFC2', front_image: null, back_image: null, extra_images: [] }
      ],
      designs_enabled: true,
      designs: [
        {
          id: 'd_oni',
          name: 'Oni',
          thumbnail: '/images/products/oni-thumb.webp',
          front_image: '/images/products/oni-f.webp',
          back_image: '/images/products/oni-b.webp',
          extra_images: [],
          color_images: {
            c_blk: { front_image: '/images/products/blk-oni-f.webp', back_image: null, extra_images: [] }
          }
        },
        { id: 'd_plain', name: 'Minimal', thumbnail: null, front_image: null, back_image: null, extra_images: [], color_images: {} }
      ]
    };

    // Tier 1: (color + design) combo non-empty image list wins
    const t1 = resolveOptionImages(prod, 'c_blk', 'd_oni');
    assert.deepEqual(t1, ['/images/products/blk-oni-f.webp']);

    // Tier 2: design-level when color has no combo override
    const t2 = resolveOptionImages(prod, 'c_sand', 'd_oni');
    assert.deepEqual(t2, ['/images/products/oni-f.webp', '/images/products/oni-b.webp']);

    // Tier 3: color-level when design has no media
    const t3 = resolveOptionImages(prod, 'c_blk', 'd_plain');
    assert.deepEqual(t3, ['/images/products/blk-f.webp']);

    // Tier 4: base fallback
    const t4 = resolveOptionImages(prod, 'c_sand', 'd_plain');
    assert.deepEqual(t4, ['/images/products/base-f.webp', '/images/products/base-b.webp', '/images/products/base-e1.webp']);
  });

  await check('validateCustomMeasurements enforces required, numeric, min/max, and strips unknown keys', async () => {
    const schema = [
      { id: 'f_chest', label: 'Chest', unit: 'in', min: 32, max: 56, required: true, helper: '' },
      { id: 'f_len', label: 'Length', unit: 'in', min: 24, max: 36, required: false, helper: '' }
    ];
    const missing = validateCustomMeasurements({}, schema);
    assert.ok(missing.error && missing.error.includes('Chest'));

    const outOfRange = validateCustomMeasurements({ f_chest: '65' }, schema);
    assert.ok(outOfRange.error && outOfRange.error.includes('at most 56'));

    const nonNum = validateCustomMeasurements({ f_chest: 'abc' }, schema);
    assert.ok(nonNum.error);

    const valid = validateCustomMeasurements({ f_chest: '41.5', f_len: '', injected: '999' }, schema);
    assert.equal(valid.error, undefined);
    assert.deepEqual(valid.value, [{ id: 'f_chest', label: 'Chest', value: 41.5, unit: 'in' }]);
  });

  // ------------------------------------------------------------------
  // 2. Option image upload endpoint + security gates
  // ------------------------------------------------------------------
  console.log('2. Option image uploads & admin CRUD:');
  let colorBlackImg = '';
  let colorCrimsonImg = '';
  let designOniImg = '';
  let comboCrimsonOniImg = '';

  await check('POST /api/products/option-image requires auth + CSRF, rejects SVG, generates WebP variants', async () => {
    const anon = await request('POST', '/api/products/option-image');
    assert.equal(anon.status, 403);

    const noAuthCsrf = await getCsrf();
    const unauth = await fetch(`http://127.0.0.1:${PORT}/api/products/option-image`, {
      method: 'POST',
      headers: { Cookie: noAuthCsrf.cookie, 'X-CSRF-Token': noAuthCsrf.token },
      body: new FormData()
    });
    assert.equal(unauth.status, 401);

    // Reject SVG
    const csrf1 = await getCsrf();
    const svgFd = new FormData();
    svgFd.append('image', new Blob(['<svg xmlns="http://www.w3.org/2000/svg"/>'], { type: 'image/svg+xml' }), 'evil.svg');
    const svgRes = await fetch(`http://127.0.0.1:${PORT}/api/products/option-image`, {
      method: 'POST',
      headers: { Cookie: `${adminCookie}; ${csrf1.cookie}`, 'X-CSRF-Token': csrf1.token },
      body: svgFd
    });
    assert.equal(svgRes.status, 400);

    // Upload valid PNGs
    const uploadColor = async (rgb) => {
      const csrf = await getCsrf();
      const buf = await makePngBuffer(rgb);
      const fd = new FormData();
      fd.append('image', new Blob([buf], { type: 'image/png' }), 'swatch.png');
      const r = await fetch(`http://127.0.0.1:${PORT}/api/products/option-image`, {
        method: 'POST',
        headers: { Cookie: `${adminCookie}; ${csrf.cookie}`, 'X-CSRF-Token': csrf.token },
        body: fd
      });
      const data = await r.json();
      assert.equal(r.status, 200, JSON.stringify(data));
      assert.ok(data.url.startsWith('/uploads/'), `Expected /uploads/ URL, got ${data.url}`);
      assert.ok(data.url.endsWith('.webp'), `Expected primary option image auto-compressed to .webp, got ${data.url}`);
      assert.ok(data.variants && data.variants['400'], '400w responsive variant generated');
      const primaryDisk = path.join(__dirname, '..', data.url.replace(/^\//, ''));
      const primaryMeta = await require('sharp')(primaryDisk).metadata();
      assert.equal(primaryMeta.format, 'webp');
      trackDiskUrl(data.url);
      Object.values(data.variants || {}).forEach(trackDiskUrl);
      return data;
    };

    const up1 = await uploadColor({ r: 20, g: 20, b: 24 });
    const up2 = await uploadColor({ r: 150, g: 25, b: 30 });
    const up3 = await uploadColor({ r: 50, g: 70, b: 120 });
    const up4 = await uploadColor({ r: 180, g: 40, b: 60 });
    colorBlackImg = up1.url;
    colorCrimsonImg = up2.url;
    designOniImg = up3.url;
    comboCrimsonOniImg = up4.url;
  });

  await check('product creation sanitizes arbitrary external URLs in option images to null', async () => {
    const csrf = await getCsrf();
    const buf = await makePngBuffer({ r: 40, g: 40, b: 40 });
    const fd = new FormData();
    fd.append('name', 'Sanitized URL Tee');
    fd.append('category', 'graphic-tees');
    fd.append('price', '3500');
    fd.append('sizes', JSON.stringify(['M', 'L']));
    fd.append('colors_enabled', 'true');
    fd.append('colors', JSON.stringify([{ id: 'clr_evil', name: 'Evil', hex: '#000000', front_image: 'https://evil.example/x.jpg' }]));
    fd.append('front_image', new Blob([buf], { type: 'image/png' }), 'front.png');
    const r = await fetch(`http://127.0.0.1:${PORT}/api/products`, {
      method: 'POST',
      headers: { Cookie: `${adminCookie}; ${csrf.cookie}`, 'X-CSRF-Token': csrf.token },
      body: fd
    });
    const body = await r.json();
    assert.equal(r.status, 201, JSON.stringify(body));
    assert.equal(body.colors[0].front_image, null, 'External URL stripped to null');
    trackDiskUrl(body.front_image);
    Object.values(body.image_variants || {}).forEach((m) => Object.values(m || {}).forEach(trackDiskUrl));
    // Clean up temporary product
    const delCsrf = await getCsrf();
    await request('DELETE', `/api/products/${body.id}`, {
      headers: { Cookie: `${adminCookie}; ${delCsrf.cookie}`, 'X-CSRF-Token': delCsrf.token }
    });
  });

  let optionProdId = 0;
  await check('admin creates a product with Colors + per-(color, size) stock + Designs + Custom Size', async () => {
    const csrf = await getCsrf();
    const baseBuf = await makePngBuffer({ r: 90, g: 90, b: 90 });
    const fd = new FormData();
    fd.append('name', 'KAGE Shinobi Custom Tee');
    fd.append('category', 'graphic-tees');
    fd.append('price', '4200');
    fd.append('unit_cost', '1500');
    fd.append('description', 'Heavyweight 280 GSM cotton.\n\nDrop-shoulder boxy silhouette.\n  • Screen-printed artwork\n  • Pre-shrunk finish');
    fd.append('sizes', JSON.stringify(['S', 'M', 'L']));
    fd.append('colors_enabled', 'true');
    fd.append('colors_required', 'true');
    fd.append('color_stock_enabled', 'true');
    fd.append('colors', JSON.stringify([
      { id: 'clr_obsidian', name: 'Obsidian', hex: '#141418', front_image: colorBlackImg, back_image: null, extra_images: [] },
      { id: 'clr_crimson', name: 'Crimson', hex: '#96191E', front_image: colorCrimsonImg, back_image: null, extra_images: [] }
    ]));
    fd.append('color_size_stock', JSON.stringify({
      clr_obsidian: { S: 0, M: 3, L: 2 },
      clr_crimson: { S: 2, M: 0, L: 1 }
    }));
    fd.append('designs_enabled', 'true');
    fd.append('designs_required', 'true');
    fd.append('designs', JSON.stringify([
      {
        id: 'dsn_oni',
        name: 'Oni Mask',
        thumbnail: designOniImg,
        front_image: designOniImg,
        back_image: null,
        extra_images: [],
        color_images: {
          clr_crimson: { front_image: comboCrimsonOniImg, back_image: null, extra_images: [] }
        }
      },
      { id: 'dsn_kanji', name: 'Shadow Kanji', thumbnail: null, front_image: null, back_image: null, extra_images: [], color_images: {} }
    ]));
    fd.append('custom_size_enabled', 'true');
    fd.append('custom_size_stock_qty', '2');
    fd.append('custom_size_fields', JSON.stringify([
      { id: 'cf_chest', label: 'Chest', unit: 'in', min: 34, max: 54, required: true, helper: 'Pit-to-pit doubled' },
      { id: 'cf_length', label: 'Length', unit: 'in', min: 24, max: 35, required: true, helper: 'Shoulder seam to hem' }
    ]));
    fd.append('front_image', new Blob([baseBuf], { type: 'image/png' }), 'base.png');

    const res = await fetch(`http://127.0.0.1:${PORT}/api/products`, {
      method: 'POST',
      headers: { Cookie: `${adminCookie}; ${csrf.cookie}`, 'X-CSRF-Token': csrf.token },
      body: fd
    });
    const data = await res.json();
    assert.equal(res.status, 201, JSON.stringify(data));
    optionProdId = data.id;
    trackDiskUrl(data.front_image);
    Object.values(data.image_variants || {}).forEach((m) => Object.values(m || {}).forEach(trackDiskUrl));

    // Verify public GET /api/products/:id hides unit_cost & exposes options + rolled-up stock
    const pub = await request('GET', `/api/products/${optionProdId}`);
    assert.equal(pub.status, 200);
    assert.equal('unit_cost' in pub.json, false, 'unit_cost never exposed publicly');
    assert.equal(pub.json.colors_enabled, true);
    assert.equal(pub.json.colors_required, true);
    assert.equal(pub.json.color_stock_enabled, true);
    assert.equal(pub.json.designs_enabled, true);
    assert.equal(pub.json.designs_required, true);
    assert.equal(pub.json.custom_size_enabled, true);
    assert.equal(pub.json.custom_size_stock_qty, 2);
    assert.equal(pub.json.size_stock, null);
    assert.equal(pub.json.stock_qty, 8);
    assert.deepEqual(pub.json.color_size_stock, {
      clr_obsidian: { S: 0, M: 3, L: 2 },
      clr_crimson: { S: 2, M: 0, L: 1 }
    });
  });

  // ------------------------------------------------------------------
  // 3. Order validation, stock decrements, cancellation restock & CSV
  // ------------------------------------------------------------------
  console.log('3. Checkout validation, atomic stock & order sanitization:');

  const placeTestOrder = async (items, phone = '03009998877') => {
    const csrf = await getCsrf();
    return request('POST', '/api/orders', {
      headers: { Cookie: csrf.cookie, 'X-CSRF-Token': csrf.token },
      body: {
        name: 'Ryuji Takahashi',
        email: 'ryuji@kage.test',
        phone,
        city: 'Islamabad',
        address: 'Street 12, F-7/2',
        payment_method: 'cod',
        items
      }
    });
  };

  await check('existing products without options still check out unchanged', async () => {
    const list = await request('GET', '/api/products');
    const legacy = list.json.find((p) => p.id !== optionProdId && p.in_stock && (p.stock_qty == null || Number(p.stock_qty) > 0));
    assert.ok(legacy, 'seeded legacy product exists');
    const res = await placeTestOrder([{ id: legacy.id, size: legacy.sizes[0] || 'L', qty: 1 }]);
    assert.equal(res.status, 201, JSON.stringify(res.json));
  });

  await check('rejects missing required color or design, forged names, and out-of-stock (color, size)', async () => {
    // Missing color
    const noColor = await placeTestOrder([{ id: optionProdId, design_id: 'dsn_oni', size: 'M', qty: 1 }]);
    assert.equal(noColor.status, 400);
    assert.match(noColor.json.error, /select a color/i);

    // Missing design
    const noDesign = await placeTestOrder([{ id: optionProdId, color_id: 'clr_obsidian', size: 'M', qty: 1 }]);
    assert.equal(noDesign.status, 400);
    assert.match(noDesign.json.error, /select a design/i);

    // Sold-out (Obsidian, S) -> 0 stock even though Crimson S has 2!
    const soldOutCombo = await placeTestOrder([{
      id: optionProdId, color_id: 'clr_obsidian', design_id: 'dsn_oni', size: 'S', qty: 1
    }]);
    assert.equal(soldOutCombo.status, 400);
    assert.match(soldOutCombo.json.error, /sold out|only/i);

    // Custom size with invalid measurement
    const badCustom = await placeTestOrder([{
      id: optionProdId,
      color_id: 'clr_obsidian',
      design_id: 'dsn_oni',
      custom_size: true,
      measurements: { cf_chest: '99', cf_length: '28' },
      qty: 1
    }]);
    assert.equal(badCustom.status, 400);
    assert.match(badCustom.json.error, /Chest/i);
  });

  let placedOptionOrderNumber = '';
  let placedOptionOrderId = 0;

  await check('places combined (color + design + standard) & (color + design + custom size) order, decrements exact pools, and sanitizes public payload', async () => {
    const res = await placeTestOrder([
      {
        id: optionProdId,
        color_id: 'clr_crimson',
        design_id: 'dsn_oni',
        size: 'S',
        qty: 2
      },
      {
        id: optionProdId,
        color_id: 'clr_obsidian',
        design_id: 'dsn_kanji',
        custom_size: true,
        measurements: { cf_chest: '42', cf_length: '29.5' },
        qty: 1
      }
    ], '03112223344');

    assert.equal(res.status, 201, JSON.stringify(res.json));
    placedOptionOrderNumber = res.json.order_number;
    await whenEmailsSettle();

    // Public response items must carry resolved image, color, design, custom_size, measurements — NEVER cost or internal stock flags
    const items = res.json.items;
    assert.equal(items.length, 2);
    assert.equal(items[0].color, 'Crimson');
    assert.equal(items[0].color_hex, '#96191E');
    assert.equal(items[0].design, 'Oni Mask');
    assert.equal(items[0].image, comboCrimsonOniImg, 'Crimson + Oni combo override image recorded on order line');
    assert.equal('cost' in items[0], false, 'unit cost stripped from public order response');
    assert.equal('stockMode' in items[0], false, 'internal stockMode stripped from public order response');

    assert.equal(items[1].custom_size, true);
    assert.equal(items[1].size, 'Custom');
    assert.deepEqual(items[1].measurements, [
      { id: 'cf_chest', label: 'Chest', value: 42, unit: 'in' },
      { id: 'cf_length', label: 'Length', value: 29.5, unit: 'in' }
    ]);

    // Check decremented stock on product
    const after = await request('GET', `/api/products/${optionProdId}`);
    assert.equal(after.json.color_size_stock.clr_crimson.S, 0, 'Crimson S decremented from 2 to 0');
    assert.equal(after.json.color_size_stock.clr_obsidian.M, 3, 'Obsidian M untouched');
    assert.equal(after.json.custom_size_stock_qty, 1, 'Custom size pool decremented from 2 to 1');
    assert.equal(after.json.stock_qty, 6, 'Standard size stock decremented by 2 (from 8 to 6)');

    // Track endpoint returns sanitized options + measurements
    const trackCsrf = await getCsrf();
    const tracked = await request('POST', '/api/orders/track', {
      headers: { Cookie: trackCsrf.cookie, 'X-CSRF-Token': trackCsrf.token },
      body: { number: placedOptionOrderNumber, phone: '03112223344' }
    });
    assert.equal(tracked.status, 200);
    assert.equal(tracked.json.items[0].color, 'Crimson');
    assert.equal(tracked.json.items[1].custom_size, true);
    assert.equal('cost' in tracked.json.items[0], false);
  });

  await check('admin orders API, CSV export, and order cancellation/re-open restore & re-decrement color×size and custom pools', async () => {
    const adminOrders = await request('GET', '/api/orders', { headers: { Cookie: adminCookie } });
    assert.equal(adminOrders.status, 200);
    const found = adminOrders.json.orders.find((o) => o.order_number === placedOptionOrderNumber);
    assert.ok(found, 'order appears in admin list');
    placedOptionOrderId = found.id;
    assert.equal(found.items[0].cost, 3000, 'admin order retains line cost (1500 * 2) for P&L');

    // CSV export includes 17th Items column with options and measurements
    const csvRes = await request('GET', '/api/orders/export/csv', { headers: { Cookie: adminCookie } });
    assert.equal(csvRes.status, 200);
    assert.match(csvRes.text, /Color: Crimson/);
    assert.match(csvRes.text, /Design: Oni Mask/);
    assert.match(csvRes.text, /Chest: 42 in/);
    assert.match(csvRes.text, /Length: 29\.5 in/);

    // Cancel order -> restores Crimson S to 2 and custom_size_stock_qty to 2
    const csrf1 = await getCsrf();
    const cancelRes = await request('PATCH', `/api/orders/${placedOptionOrderId}/status`, {
      headers: { Cookie: `${adminCookie}; ${csrf1.cookie}`, 'X-CSRF-Token': csrf1.token },
      body: { status: 'cancelled' }
    });
    assert.equal(cancelRes.status, 200);
    await whenEmailsSettle();

    const restored = await request('GET', `/api/products/${optionProdId}`);
    assert.equal(restored.json.color_size_stock.clr_crimson.S, 2, 'Crimson S restored on cancel');
    assert.equal(restored.json.custom_size_stock_qty, 2, 'Custom size pool restored on cancel');

    // Re-open cancelled order -> re-decrements both pools
    const csrf2 = await getCsrf();
    const reopenRes = await request('PATCH', `/api/orders/${placedOptionOrderId}/status`, {
      headers: { Cookie: `${adminCookie}; ${csrf2.cookie}`, 'X-CSRF-Token': csrf2.token },
      body: { status: 'confirmed' }
    });
    assert.equal(reopenRes.status, 200);
    await whenEmailsSettle();

    const redecremented = await request('GET', `/api/products/${optionProdId}`);
    assert.equal(redecremented.json.color_size_stock.clr_crimson.S, 0);
    assert.equal(redecremented.json.custom_size_stock_qty, 1);
  });

  await check('Review settings: admin toggles reviews_require_order and reviews_enabled end-to-end', async () => {
    // 1. Default settings: enabled = true, require_order = true, public Cache-Control with zero Set-Cookie
    const defRes = await request('GET', '/api/reviews/settings');
    assert.equal(defRes.status, 200);
    assert.deepEqual(defRes.json, { reviews_enabled: true, reviews_require_order: true });
    assert.equal(defRes.headers['set-cookie'], undefined, 'Public /api/reviews/settings never sets CSRF cookie');

    // Submitting without order/phone fails with 400 when reviews_require_order is true
    const c0 = await getCsrf();
    const blockedNoOrder = await request('POST', '/api/reviews', {
      headers: { Cookie: c0.cookie, 'X-CSRF-Token': c0.token },
      body: { product_id: optionProdId, rating: 5, name: 'Hana', comment: 'First line\nSecond line' }
    });
    assert.equal(blockedNoOrder.status, 400);

    // 2. Admin disables order verification (reviews_require_order = false)
    const c1 = await getCsrf();
    const patchOpen = await request('PATCH', '/api/admin/review-settings', {
      headers: { Cookie: `${adminCookie}; ${c1.cookie}`, 'X-CSRF-Token': c1.token },
      body: { reviews_require_order: false }
    });
    assert.equal(patchOpen.status, 200);
    // The admin payload also carries the Task-1 delivered review-request flag.
    assert.deepEqual(patchOpen.json, { reviews_enabled: true, reviews_require_order: false, review_invite_enabled: true });

    // Shopper can now submit a review without any order_number or phone
    const c2 = await getCsrf();
    const openReview = await request('POST', '/api/reviews', {
      headers: { Cookie: c2.cookie, 'X-CSRF-Token': c2.token },
      body: { product_id: optionProdId, rating: 5, name: 'Hana', comment: 'First line\nSecond line' }
    });
    assert.equal(openReview.status, 201, JSON.stringify(openReview.json));
    assert.equal(openReview.json.approved, true);

    // Public reviews and product aggregates include the open review
    const pubRevs = await request('GET', `/api/reviews?product_id=${optionProdId}`);
    assert.equal(pubRevs.status, 200);
    assert.equal(pubRevs.json.length, 1);
    assert.equal(pubRevs.json[0].customer_name, 'Hana');
    assert.equal(pubRevs.json[0].comment, 'First line\nSecond line');

    const prodWithRating = await request('GET', `/api/products/${optionProdId}`);
    assert.equal(prodWithRating.json.review_count, 1);
    assert.equal(prodWithRating.json.avg_rating, 5);

    // 3. Admin disables reviews completely (reviews_enabled = false)
    const c3 = await getCsrf();
    const patchOff = await request('PATCH', '/api/admin/review-settings', {
      headers: { Cookie: `${adminCookie}; ${c3.cookie}`, 'X-CSRF-Token': c3.token },
      body: { reviews_enabled: false }
    });
    assert.equal(patchOff.status, 200);
    assert.deepEqual(patchOff.json, { reviews_enabled: false, reviews_require_order: false, review_invite_enabled: true });

    // Public GET /api/reviews and /api/reviews/featured return [], POST returns 403, product review_count = 0
    const hiddenRevs = await request('GET', `/api/reviews?product_id=${optionProdId}`);
    assert.deepEqual(hiddenRevs.json, []);
    const hiddenFeatured = await request('GET', '/api/reviews/featured');
    assert.deepEqual(hiddenFeatured.json, []);

    const c4 = await getCsrf();
    const rejectedSubmit = await request('POST', '/api/reviews', {
      headers: { Cookie: c4.cookie, 'X-CSRF-Token': c4.token },
      body: { product_id: optionProdId, rating: 5, name: 'Kenji', comment: 'Should be blocked' }
    });
    assert.equal(rejectedSubmit.status, 403);

    const prodWithoutRating = await request('GET', `/api/products/${optionProdId}`);
    assert.equal(prodWithoutRating.json.review_count, 0);
    assert.equal(prodWithoutRating.json.avg_rating, null);

    // Restore reviews_enabled = true (keep reviews_require_order = false for Chromium UI check, then restore default)
    const c5 = await getCsrf();
    const restoreOpen = await request('PATCH', '/api/admin/review-settings', {
      headers: { Cookie: `${adminCookie}; ${c5.cookie}`, 'X-CSRF-Token': c5.token },
      body: { reviews_enabled: true, reviews_require_order: false }
    });
    assert.equal(restoreOpen.status, 200);
  });

  // ------------------------------------------------------------------
  // 4. Real Chromium UI verification (Desktop 1440px + Mobile 375px + Admin)
  // ------------------------------------------------------------------
  console.log('4. Real Chromium storefront & admin UI:');
  const browser = await launchChromium();
  try {
    await check('Desktop & Mobile Chromium: color/design gallery swap, sold-out combo disabling, custom size validation, cart, checkout & admin drawer', async () => {
      const page = await browser.newPage();
      await page.setViewport({ width: 1440, height: 900 });
      const pageErrors = [];
      page.on('pageerror', (e) => pageErrors.push(e.message));

      await page.goto(`http://127.0.0.1:${PORT}/product/${optionProdId}`, { waitUntil: 'domcontentloaded' });
      await waitForCatalog(page);
      await page.waitForSelector('#detailColorPicker .color-swatch-btn');

      // Swatches & design chips rendered + actual SVG fill colors work under strict CSP (zero CSP violations)
      const cspViolations = [];
      await page.exposeFunction('__recordCspViolation', (prop) => cspViolations.push(prop));
      await page.evaluate(() => {
        document.addEventListener('securitypolicyviolation', (e) => window.__recordCspViolation(e.blockedURI + ':' + e.violatedDirective));
      });

      const counts = await page.evaluate(() => {
        const circles = Array.from(document.querySelectorAll('#detailColorPicker .color-swatch-btn svg circle'));
        const descEl = document.getElementById('detailDesc');
        return {
          swatches: document.querySelectorAll('#detailColorPicker .color-swatch-btn').length,
          swatchFills: circles.map(c => c.getAttribute('fill')),
          designs: document.querySelectorAll('#detailDesignPicker .design-btn').length,
          customBtnVisible: Boolean(document.querySelector('#detailSizePicker .size-btn-custom')),
          descWhiteSpace: descEl ? getComputedStyle(descEl).whiteSpace : '',
          descText: descEl ? descEl.textContent : ''
        };
      });
      assert.equal(counts.swatches, 2);
      assert.deepEqual(counts.swatchFills, ['#141418', '#96191E'], 'Storefront color swatches render exact hex fills via SVG without CSP stripping');
      assert.equal(counts.designs, 2);
      assert.equal(counts.customBtnVisible, true);
      assert.equal(counts.descWhiteSpace, 'pre-wrap', 'Description preserves typed line breaks and spacing via pre-wrap');
      assert.ok(counts.descText.includes('Heavyweight 280 GSM cotton.\n\nDrop-shoulder boxy silhouette.'), 'Description text retains exact newlines');

      // Select Crimson + Oni Mask -> main image swaps to comboCrimsonOniImg
      // Also verify selecting a color/design scrolls user back up to the product image when scrolled down
      await page.setViewport({ width: 375, height: 667 });
      await page.evaluate(() => window.scrollTo(0, 900));
      const scrollBefore = await page.evaluate(() => window.scrollY);
      assert.ok(scrollBefore > 200, 'Page scrolled down past main product image on mobile');

      await page.evaluate(() => {
        document.querySelector('#detailColorPicker .color-swatch-btn[data-color-id="clr_crimson"]').click();
      });
      await page.waitForFunction(() => window.scrollY < 180, { timeout: 3000 });

      await page.setViewport({ width: 1440, height: 900 });
      await page.evaluate(() => {
        document.querySelector('#detailDesignPicker .design-btn[data-design-id="dsn_oni"]').click();
      });
      const mainSrc = await page.$eval('#galleryTrack img', (el) => el.getAttribute('src'));
      assert.ok(mainSrc.includes(path.basename(comboCrimsonOniImg)), `Expected combo image, got ${mainSrc}`);

      // Verify review verify-order inputs are hidden when reviews_require_order === false
      await page.waitForFunction(() => {
        const verifyEl = document.querySelector('#reviewsSection .review-verify');
        return verifyEl && verifyEl.hidden === true;
      });

      // For Crimson: S was sold out by earlier order (0), M is 0, L has 1
      const sizeStates = await page.evaluate(() => ({
        sDisabled: document.querySelector('#detailSizePicker .size-btn[data-size="S"]').disabled,
        lDisabled: document.querySelector('#detailSizePicker .size-btn[data-size="L"]').disabled
      }));
      assert.equal(sizeStates.sDisabled, true, 'Crimson S is disabled when its (color, size) stock is 0');
      assert.equal(sizeStates.lDisabled, false, 'Crimson L is enabled with stock 1');

      // Switch to Custom size -> measurement panel opens & validates required inputs
      await page.evaluate(() => {
        document.querySelector('#detailSizePicker .size-btn-custom').click();
      });
      const panelHidden = await page.$eval('#detailCustomSizePanel', (el) => el.hidden);
      assert.equal(panelHidden, false, 'Custom size measurement panel becomes visible');

      // Try Add to Cart with empty measurements -> inline error shown
      await page.click('#addToCartBtn');
      const errVisible = await page.$eval('#detailCustomSizeError', (el) => !el.hidden && el.textContent.trim().length > 0);
      assert.equal(errVisible, true, 'Empty custom measurement triggers inline validation message');

      // Fill valid measurements & add to cart
      await page.type('#customField_cf_chest', '40.5');
      await page.type('#customField_cf_length', '28');
      await page.click('#addToCartBtn');

      const cartState = await page.evaluate(() => ({
        text: document.getElementById('cartItems').textContent,
        dotFill: document.querySelector('#cartItems svg.color-swatch-dot-inline circle')?.getAttribute('fill') || null
      }));
      assert.match(cartState.text, /Crimson/);
      assert.match(cartState.text, /Oni Mask/);
      assert.match(cartState.text, /Chest: 40\.5 in/);
      assert.equal(cartState.dotFill, '#96191E', 'Cart item renders inline SVG color swatch dot');

      // Check mobile viewport (375x812) has no horizontal overflow on the product page
      await page.setViewport({ width: 375, height: 812 });
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
      assert.equal(overflow, false, 'No horizontal scroll on 375px mobile detail page with options');

      // Verify Admin panel loads product options into form, renders SVG swatches, auto-opens customized design-combo overrides, & toggles review settings
      const adminPage = await browser.newPage();
      adminPage.on('pageerror', (e) => pageErrors.push(e.message));
      await adminPage.setViewport({ width: 1440, height: 900 });
      await adminPage.goto(`http://127.0.0.1:${PORT}/admin`, { waitUntil: 'domcontentloaded' });
      await adminPage.type('#loginEmail', 'opt-admin@kage.test');
      await adminPage.type('#loginPassword', 'supersecret-options-admin-1');
      await adminPage.click('#loginBtn');
      await adminPage.waitForFunction(() => {
        const appEl = document.getElementById('dashboard');
        return appEl && getComputedStyle(appEl).display !== 'none';
      });

      // Open Orders section and open the drawer for placedOptionOrderId
      await adminPage.click('.sidebar-nav [data-section="orders"]');
      await adminPage.waitForSelector(`[data-action="open-order"][data-id="${placedOptionOrderId}"]`);
      await adminPage.click(`[data-action="open-order"][data-id="${placedOptionOrderId}"]`);
      await adminPage.waitForFunction(() => {
        const d = document.getElementById('orderDrawer');
        return d && !d.hidden;
      });
      const drawerText = await adminPage.$eval('#orderDrawerBody', (el) => el.textContent);
      assert.match(drawerText, /Color: Crimson/);
      assert.match(drawerText, /Design: Oni Mask/);
      assert.match(drawerText, /Custom size \(Chest: 42 in, Length: 29\.5 in\)/);

      // Edit the product in Admin and verify Colors, Designs, Custom Size sections + SVG color swatches + open combo details
      await adminPage.click('[data-action="close-order-drawer"]');
      await adminPage.click('.sidebar-nav [data-section="products"]');
      await adminPage.waitForSelector(`[data-action="edit-product"][data-id="${optionProdId}"]`);
      await adminPage.click(`[data-action="edit-product"][data-id="${optionProdId}"]`);
      const adminFormState = await adminPage.evaluate(() => ({
        colorsEnabled: document.getElementById('prodColorsEnabled').checked,
        colorStockEnabled: document.getElementById('prodColorStockEnabled').checked,
        designsEnabled: document.getElementById('prodDesignsEnabled').checked,
        customSizeEnabled: document.getElementById('prodCustomSizeEnabled').checked,
        colorCards: document.querySelectorAll('#adminColorsList .opt-card').length,
        designCards: document.querySelectorAll('#adminDesignsList .opt-card').length,
        customCards: document.querySelectorAll('#adminCustomFieldsList .opt-card').length,
        matrixSwatchFills: Array.from(document.querySelectorAll('#adminColorStockGrid svg.color-dot-sm circle')).map(c => c.getAttribute('fill')),
        firstDesignComboOpen: document.querySelector('#adminDesignsList details.design-combo-details')?.open || false,
        comboSwatchFills: Array.from(document.querySelectorAll('#adminDesignsList details.design-combo-details svg.color-dot-sm circle')).slice(0, 2).map(c => c.getAttribute('fill'))
      }));
      assert.deepEqual(adminFormState, {
        colorsEnabled: true,
        colorStockEnabled: true,
        designsEnabled: true,
        customSizeEnabled: true,
        colorCards: 2,
        designCards: 2,
        customCards: 2,
        matrixSwatchFills: ['#141418', '#96191E'],
        firstDesignComboOpen: true,
        comboSwatchFills: ['#141418', '#96191E']
      });

      // Verify Admin Reviews tab toggles review settings live
      await adminPage.click('.sidebar-nav [data-section="reviews"]');
      await adminPage.waitForSelector('#reviewsEnabledToggle');
      await adminPage.waitForFunction(() => document.getElementById('reviewsRequireOrderToggle').checked === false);
      await adminPage.click('#reviewsRequireOrderToggle');
      await adminPage.waitForFunction(async () => {
        const r = await fetch('/api/reviews/settings');
        const d = await r.json();
        return d.reviews_enabled === true && d.reviews_require_order === true;
      });

      // Check mobile admin viewport (375x812) has no uncaught errors
      await adminPage.setViewport({ width: 375, height: 812 });
      assert.deepEqual(cspViolations, [], 'Zero CSP violations on storefront');
      assert.deepEqual(pageErrors, [], 'Zero uncaught browser errors across storefront + admin');
      await page.close();
      await adminPage.close();
    });
  } finally {
    await browser.close();
  }

  // Cleanup disk images created by test
  for (const file of uploadedDiskFiles) {
    try { fs.unlinkSync(file); } catch (_) { /* already deleted or missing */ }
  }
  await new Promise((resolve) => server.close(resolve));

  if (failures.length) {
    console.error(`\n${failures.length} product-options test(s) failed.`);
    process.exit(1);
  }
  console.log('\nAll product-options tests passed.\n');
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
