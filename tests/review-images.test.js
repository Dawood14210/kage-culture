// ================================================================
// KAGE Culture — Review image attachment & automatic compression tests
// ================================================================
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const sharp = require('sharp');

process.env.NODE_ENV = 'test';
process.env.ALLOW_ADMIN_SETUP = 'true';
process.env.DB_IN_MEMORY = '1';
process.env.SITE_URL = 'https://shop.kage.test';

const { app, ensureReady } = require('../server');

async function run() {
  await ensureReady();
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const createdFiles = [];

  try {
    // Helper to grab CSRF cookie + token
    const csrfRes = await fetch(`${baseUrl}/api/csrf`);
    assert.equal(csrfRes.status, 200);
    const csrfCookie = (csrfRes.headers.get('set-cookie') || '').split(';')[0];
    const csrfJson = await csrfRes.json();
    const csrfToken = csrfJson.csrfToken || csrfJson.token || csrfCookie.split('=')[1];

    // Set up and log in as admin to toggle open reviews for testing
    const setupRes = await fetch(`${baseUrl}/api/admin/setup`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-CSRF-Token': csrfToken,
        Cookie: csrfCookie
      },
      body: JSON.stringify({ email: 'root@kage.test', password: 'supersecret-admin-1' })
    });
    assert.equal(setupRes.status, 200, 'admin setup should succeed: ' + await setupRes.text());

    const loginRes = await fetch(`${baseUrl}/api/admin/login`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-CSRF-Token': csrfToken,
        Cookie: csrfCookie
      },
      body: JSON.stringify({ email: 'root@kage.test', password: 'supersecret-admin-1' })
    });
    assert.equal(loginRes.status, 200, 'admin login should succeed');
    const adminCookies = [
      csrfCookie,
      ...(loginRes.headers.getSetCookie ? loginRes.headers.getSetCookie() : [loginRes.headers.get('set-cookie') || ''])
        .map(c => c.split(';')[0])
        .filter(Boolean)
    ].join('; ');

    const patchSettings = await fetch(`${baseUrl}/api/admin/review-settings`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        'X-CSRF-Token': csrfToken,
        Cookie: adminCookies
      },
      body: JSON.stringify({ reviews_enabled: true, reviews_require_order: false })
    });
    assert.equal(patchSettings.status, 200);

    // 1. Create a large 1600x1200 PNG image with noise so it is sizable (> 1 MB, < 8 MB)
    const width = 1600;
    const height = 1200;
    const rawPixels = Buffer.alloc(width * height * 3);
    for (let i = 0; i < rawPixels.length; i += 3) {
      rawPixels[i] = (i * 17) & 255;
      rawPixels[i + 1] = (i * 31) & 255;
      rawPixels[i + 2] = (i * 47) & 255;
    }
    const largePng = await sharp(rawPixels, { raw: { width, height, channels: 3 } })
      .png({ compressionLevel: 0 })
      .toBuffer();
    assert.ok(largePng.length > 250 * 1024, 'test PNG should be large before compression');

    // Submit review with attached image via multipart/form-data
    const fd = new FormData();
    fd.append('product_id', '1');
    fd.append('rating', '5');
    fd.append('name', 'Aisha');
    fd.append('comment', 'Great heavy cotton fit!');
    fd.append('images', new Blob([largePng], { type: 'image/png' }), 'photo.png');

    const postRes = await fetch(`${baseUrl}/api/reviews`, {
      method: 'POST',
      headers: { 'X-CSRF-Token': csrfToken, Cookie: csrfCookie },
      body: fd
    });
    assert.equal(postRes.status, 201);
    const postData = await postRes.json();
    assert.equal(postData.success, true);
    assert.equal(Array.isArray(postData.images), true);
    assert.equal(postData.images.length, 1);
    assert.ok(postData.images[0].endsWith('.webp'), 'stored image should be converted to WebP');
    // Must not mention compression in the response
    assert.ok(!/compress|optimi[sz]/i.test(JSON.stringify(postData)), 'API response must not mention compression');

    const storedPath = path.join(__dirname, '..', postData.images[0]);
    createdFiles.push(storedPath);
    assert.ok(fs.existsSync(storedPath), 'compressed image file should exist on disk');
    const storedBytes = fs.readFileSync(storedPath);
    assert.ok(storedBytes.length < largePng.length, 'stored image must be smaller than original');
    const meta = await sharp(storedBytes).metadata();
    assert.equal(meta.format, 'webp');
    assert.ok(meta.width <= 1200 && meta.height <= 1200, 'stored image dimensions must be <= 1200px');
    console.log(`  ✅ review image automatically compressed (${largePng.length}B → ${storedBytes.length}B, ${meta.width}x${meta.height} webp)`);

    // 2. GET /api/reviews returns the attached image
    const getRes = await fetch(`${baseUrl}/api/reviews?product_id=1`);
    assert.equal(getRes.status, 200);
    const reviews = await getRes.json();
    const saved = reviews.find(r => r.customer_name === 'Aisha');
    assert.ok(saved, 'review should be returned by GET /api/reviews');
    assert.deepEqual(saved.images, postData.images);
    console.log('  ✅ GET /api/reviews returns attached images');

    // 3. Reject non-image file
    const badFd = new FormData();
    badFd.append('product_id', '2');
    badFd.append('rating', '5');
    badFd.append('comment', 'Bad file');
    badFd.append('images', new Blob(['hello world'], { type: 'text/plain' }), 'notes.txt');
    const badRes = await fetch(`${baseUrl}/api/reviews`, {
      method: 'POST',
      headers: { 'X-CSRF-Token': csrfToken, Cookie: csrfCookie },
      body: badFd
    });
    assert.equal(badRes.status, 400);
    console.log('  ✅ non-image review attachments are rejected with 400');

    // 4. Reject more than 3 images
    const tinyPng = await sharp({ create: { width: 10, height: 10, channels: 3, background: { r: 20, g: 20, b: 20 } } }).png().toBuffer();
    const tooManyFd = new FormData();
    tooManyFd.append('product_id', '2');
    tooManyFd.append('rating', '5');
    for (let i = 0; i < 4; i++) {
      tooManyFd.append('images', new Blob([tinyPng], { type: 'image/png' }), `p${i}.png`);
    }
    const tooManyRes = await fetch(`${baseUrl}/api/reviews`, {
      method: 'POST',
      headers: { 'X-CSRF-Token': csrfToken, Cookie: csrfCookie },
      body: tooManyFd
    });
    assert.equal(tooManyRes.status, 400);
    console.log('  ✅ more than 3 review images are rejected with 400');

    // 5. Deleting the review cleans up the stored image file
    const delRes = await fetch(`${baseUrl}/api/reviews/${saved.id}`, {
      method: 'DELETE',
      headers: { 'X-CSRF-Token': csrfToken, Cookie: adminCookies }
    });
    assert.equal(delRes.status, 200);
    assert.equal(fs.existsSync(storedPath), false, 'deleting review should remove its image file');
    console.log('  ✅ deleting review cleans up stored image file');

    // 6. Storefront HTML has photo input and does not mention compression
    const indexHtml = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
    assert.ok(indexHtml.includes('id="rvImages"'), 'review form should include photo input');
    const reviewSection = indexHtml.slice(indexHtml.indexOf('id="reviewsSection"'), indexHtml.indexOf('id="stickyCartBar"'));
    assert.ok(!/compress|optimi[sz]/i.test(reviewSection), 'review UI must not mention compression');
    console.log('  ✅ storefront review form exposes photo upload without mentioning compression');

    console.log('\nAll review image checks passed.');
  } finally {
    for (const f of createdFiles) {
      try { if (fs.existsSync(f)) fs.unlinkSync(f); } catch (e) { /* ignore */ }
    }
    await new Promise(resolve => server.close(resolve));
  }
}

run().catch((err) => {
  console.error('❌ review-images.test.js failed:', err);
  process.exit(1);
});
