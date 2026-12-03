// KAGE Culture storefront bundle (PERF-1: extracted from index.html).
// First: the marquee top-up, which ran mid-parse from its own block.
// It only measures the topbar above it, so running at bundle start
// (end of body) keeps its seamless-loop guarantee.

// PERF (2026-11-23): boot needs three public GETs (catalog, category cards,
// featured reviews). They used to be issued from deep inside boot — hundreds
// of milliseconds after this bundle started running, because each one waited
// for the code path that consumes it — which is what put the catalog request
// near the end of the waterfall. Starting them here, as the first statements
// of the bundle, overlaps all three with the rest of boot; nothing awaits them
// until it actually needs the data. Rate-limit and cache semantics are
// unchanged: still one request each, still revalidated by Cache-Control/ETag.
var EARLY_FETCHES = Object.create(null);
function earlyFetch(url) {
  if (EARLY_FETCHES[url]) return EARLY_FETCHES[url];
  var pending = fetch(url);
  EARLY_FETCHES[url] = pending;
  // A consumer may never run (offline boot, seed-only paint). Attaching a
  // handler to a separate branch keeps that from becoming an unhandled
  // rejection while leaving the original promise intact for awaiters.
  pending.catch(function () {});
  return pending;
}
function consumeEarlyFetch(url) {
  var pending = EARLY_FETCHES[url];
  if (!pending) return null;
  delete EARLY_FETCHES[url];
  return pending;
}
earlyFetch('/api/products');
earlyFetch('/api/category-cards');
earlyFetch('/api/reviews/featured');

// ================================================================
// Review-email deep link (Task 1): /product/<id>?review=1&order=<NUMBER>
// ----------------------------------------------------------------
// Captured HERE, as the first thing the bundle does, because SPA routing
// rewrites location later and the parameters would be lost. The values are
// parsed once, sanitised hard (order numbers are A-Z/0-9/dash, max 40 chars)
// and only ever written with .value / .textContent — never into markup, so a
// crafted link cannot inject anything (no XSS). Remembering it in memory (not
// sessionStorage) keeps a later refresh a normal product visit.
// ================================================================
var REVIEW_DEEP_LINK = (function () {
  try {
    var params = new URLSearchParams(window.location.search || '');
    // Only the exact review-email marker is honoured.
    if (params.get('review') !== '1') return null;
    var pathMatch = /^\/product\/(\d{1,16})\/?$/.exec(window.location.pathname || '');
    if (!pathMatch) return null;
    // Strict shape first: a genuine order number is A-Z / 0-9 / dash only,
    // 3-40 characters. Anything that would need characters stripped (markup,
    // spaces, phone-like values with +) is rejected outright — the deep link
    // only ever fires for a well-formed number, never for a "cleaned up"
    // attacker string. The sanitiser stays available for user typing.
    var raw = String(params.get('order') || '').trim().toUpperCase();
    if (!/^[A-Z0-9][A-Z0-9-]{2,39}$/.test(raw)) return null;
    return { productId: Number(pathMatch[1]), orderNumber: sanitizeOrderNumberInput(raw) };
  } catch (e) { return null; }
})();
function sanitizeOrderNumberInput(value) {
  return String(value == null ? '' : value).toUpperCase().replace(/[^A-Z0-9-]/g, '').slice(0, 40);
}

      // Marquee top-up: the loop is seamless only while one group is at least
      // as wide as the viewport (the track shows group N while group N+1 slides
      // in). On very wide screens, clone items into BOTH groups until that
      // holds, keeping their widths identical so the -50% loop stays seamless.
      (function () {
        var track = document.querySelector('.topbar-track');
        if (!track) return;
        var groups = track.querySelectorAll('.topbar-group');
        if (groups.length < 2) return;
        var item = groups[0].querySelector('.topbar-item');
        if (!item) return;
        var need = Math.ceil(window.innerWidth / Math.max(item.offsetWidth, 1)) + 1;
        while (groups[0].children.length < need) {
          groups[0].appendChild(item.cloneNode(true));
          groups[1].appendChild(item.cloneNode(true));
        }
      })();
    
// ---- main storefront script (was the end-of-body inline block) ----

    // The catalog arrives from the server: page 1 is inlined in the HTML shell
    // (#kageCatalogSeed) so the grid paints without waiting, and the rest loads
    // via /api/products?page=N (see loadRemainingCatalogPages). The old bundled
    // demo catalogue and its data-URI art were removed in Phase 3 — no product
    // ships in the JS bundle any more.
    let allProducts = [];

    let cart = [];
    let shopStateReady = false;
    const CUSTOM_SIZE_TOKEN = 'Custom';
    function persistShopState() {
      if (!shopStateReady) return;
      try {
        localStorage.setItem('kageCart', JSON.stringify(cart.map(i => ({
          id: i.id,
          size: i.size,
          qty: i.qty,
          color_id: i.color_id || null,
          color: i.color || null,
          color_hex: i.color_hex || null,
          design_id: i.design_id || null,
          design: i.design || null,
          custom_size: !!i.custom_size,
          measurements: Array.isArray(i.measurements) ? i.measurements : null
        }))));
        localStorage.setItem('kageWishlist', JSON.stringify([...wishlist]));
      } catch (e) { /* private mode / storage disabled */ }
    }
    function restoreShopState() {
      try {
        const saved = JSON.parse(localStorage.getItem('kageCart') || '[]');
        cart = Array.isArray(saved) ? saved.slice(0, 50).map(i => {
          const p = allProducts.find(x => x.id === Number(i.id));
          if (!p) return null;
          const requested = Math.max(0, Math.floor(Number(i.qty) || 0));
          const isCustom = Boolean(i.custom_size) || String(i.size || '') === CUSTOM_SIZE_TOKEN;
          const colorId = i.color_id || null;
          const designId = i.design_id || null;
          const avail = sizeAvailable(p, isCustom ? CUSTOM_SIZE_TOKEN : i.size, colorId);
          const cap = maxQtyFor(p, isCustom ? CUSTOM_SIZE_TOKEN : i.size, colorId);
          const qty = avail ? Math.min(cap, requested) : requested;
          if (!qty) return null;
          const resolvedImgs = resolveGalleryImages(p, colorId, designId);
          return {
            ...p,
            images: resolvedImgs.length ? resolvedImgs : p.images,
            size: isCustom ? CUSTOM_SIZE_TOKEN : i.size,
            qty,
            color_id: colorId,
            color: i.color || null,
            color_hex: i.color_hex || null,
            design_id: designId,
            design: i.design || null,
            custom_size: isCustom,
            measurements: isCustom && Array.isArray(i.measurements) ? i.measurements : null
          };
        }).filter(Boolean) : [];
        const ids = JSON.parse(localStorage.getItem('kageWishlist') || '[]');
        wishlist.clear();
        if (Array.isArray(ids)) ids.forEach(id => {
          const p = allProducts.find(x => x.id === Number(id));
          if (p) wishlist.add(p.id);
        });
      } catch (e) { cart = []; wishlist.clear(); }
      shopStateReady = true;
      document.getElementById('wishlistCount').textContent = wishlist.size;
      syncBadgeLabel('wishlistNav', wishlist.size, 'Wishlist');
      updateCartUI();
      renderWishlistDrawer();
    }
    let currentProduct = null;
    let detailQty = 1;
    let detailSize = 'L';
    let detailColorId = null;
    let detailDesignId = null;
    let detailCustomDraft = {};
    let detailActiveImages = [];
    let detailAngle = 0;
    let currentCollectionFilter = 'all';
    // Server-side pagination state (F21). The grid reveals GRID_PAGE more
    // cards per "Load more" click; when the loaded set is exhausted but the
    // server still has pages, the next page is fetched first.
    const GRID_PAGE = 8;
    let visibleCount = GRID_PAGE;
    let catalogNextPage = 2;        // next page of /api/products to append
    let catalogTotal = 0;           // full catalog size, from the seed/envelope
    let catalogExhausted = false;   // every page is loaded into allProducts
    let catalogLoadPromise = null;  // memoized sequential page loader

    // The shop grid (#shopSection) replaces the marketing homepage while a
    // collection is open or a search is active. `shopCollectionMode` is set by
    // navigateTo()/initShop(); a non-empty search query counts as well, so the
    // grid is visible iff "collection view OR search results" is true.
    let shopCollectionMode = false;
    function applyShopVisibility() {
      const sec = document.getElementById('shopSection');
      if (!sec) return;
      const show = shopCollectionMode || searchQuery.trim() !== '';
      sec.classList.toggle('shop-visible', show);
      document.body.classList.toggle('showing-shop', show);
    }

    // ---------- Shop state: search / wishlist / filters ----------
    let searchQuery = '';
    const wishlist = new Set();
    let wishlistOnly = false;

    // Heart glyph for every wishlist button. Kept byte-identical to the navbar's
    // (same path, 20x20, stroked with currentColor) so the card and nav hearts
    // can never drift apart again; a saved item fills it via the `.active svg`
    // rule in the wishlist-icon block.
    const HEART_SVG = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z"/></svg>';
    const filterState = {
      cats: new Set(['graphic-tees', 'anime', 'pants']),
      priceMin: 0,
      priceMax: 10000,
      size: ''
    };

    function fmt(n) { return Number(n).toLocaleString('en-IN'); }

    // CSRF token helpers — the token lives in the kage.csrf cookie.
    const _origFetch = window.fetch;
    function getCsrfToken() {
      const cookies = document.cookie.split(';').map(c => c.trim());
      const csrfCookie = cookies.find(c => c.startsWith('kage.csrf='));
      return csrfCookie ? csrfCookie.split('=')[1] : '';
    }
    function hasHeader(headers, name) {
      if (!headers) return false;
      if (typeof headers.has === 'function') return headers.has(name);
      return Object.keys(headers).some(k => k.toLowerCase() === name.toLowerCase());
    }
    function setHeader(headers, name, value) {
      if (!headers) return { [name]: value };
      if (typeof headers.set === 'function') { headers.set(name, value); return headers; }
      headers[name] = value;
      return headers;
    }

    // Public cacheable API reads (/api/products, /api/products/:id, /api/reviews)
    // deliberately never send Set-Cookie, so a visitor whose cookie is missing
    // (fresh browser, cleared cookies, 24h expiry) asks the small no-store
    // /api/csrf endpoint for a token before the first state-changing request.
    // One in-flight request per page load; retried if it came back empty.
    let csrfTokenRequest = null;
    function ensureCsrfToken() {
      const existing = getCsrfToken();
      if (existing) return Promise.resolve(existing);
      if (!csrfTokenRequest) {
        csrfTokenRequest = _origFetch.call(window, '/api/csrf', { cache: 'no-store' })
          .then(res => (res && res.ok ? res.json() : null))
          .then(data => getCsrfToken() || (data && data.token) || '')
          .catch(() => getCsrfToken())
          .then(token => { if (!token) csrfTokenRequest = null; return token; });
      }
      return csrfTokenRequest;
    }

    // Monkey-patch fetch to automatically add the CSRF token to state-changing
    // requests, fetching one first when the cookie is not there yet.
    window.fetch = async function(url, opts) {
      if (opts && opts.method && ['POST','PUT','PATCH','DELETE'].includes(opts.method.toUpperCase())) {
        if (!hasHeader(opts.headers, 'X-CSRF-Token')) {
          const token = await ensureCsrfToken();
          if (token) opts.headers = setHeader(opts.headers, 'X-CSRF-Token', token);
        }
      }
      return _origFetch.call(this, url, opts);
    };

    // Escape user-provided text before injecting into innerHTML (prevents stored XSS)
    function esc(s) {
      return String(s == null ? '' : s)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
    }

    function placeholderImg(name) {
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 300 400"><rect fill="#C4BEB0" width="300" height="400"/><text x="150" y="195" text-anchor="middle" fill="#4A4433" font-family="sans-serif" font-size="24">↑</text><text x="150" y="215" text-anchor="middle" fill="#7A7468" font-family="sans-serif" font-size="10">${esc(name)}</text></svg>`;
      return 'data:image/svg+xml,' + encodeURIComponent(svg);
    }

    // ---------- Loading feedback: button spinners + skeleton placeholders ----------
    // Every async action swaps its button to a spinner (and disables it) for
    // the duration of the request, then restores the exact original markup.
    // Skeleton placeholders mirror the real layout so content that loads
    // async never leaves a blank gap. They carry no text and are aria-hidden;
    // the container is marked aria-busy while loading.
    const SPINNER_HTML = '<span class="spinner" aria-hidden="true"></span>';
    function setButtonLoading(btn, loading, label) {
      if (!btn) return;
      if (loading) {
        if (btn.dataset._loading === '1') return;
        btn.dataset._loading = '1';
        btn.dataset._origHtml = btn.innerHTML;
        btn.dataset._origDisabled = btn.disabled ? '1' : '0';
        btn.disabled = true;
        btn.setAttribute('aria-busy', 'true');
        btn.classList.add('is-loading');
        const text = label != null ? label : (btn.textContent || '').trim();
        btn.innerHTML = SPINNER_HTML + (text ? '<span class="btn-loading-label">' + esc(text) + '</span>' : '');
      } else {
        if (btn.dataset._loading !== '1') return;
        delete btn.dataset._loading;
        if (btn.dataset._origHtml != null) btn.innerHTML = btn.dataset._origHtml;
        delete btn.dataset._origHtml;
        btn.disabled = btn.dataset._origDisabled === '1';
        delete btn.dataset._origDisabled;
        btn.removeAttribute('aria-busy');
        btn.classList.remove('is-loading');
      }
    }
    function skeletonProductCards(n) {
      let html = '';
      for (let i = 0; i < (n || 8); i++) {
        html += '<div class="skel-card" aria-hidden="true">'
          + '<div class="skeleton skel-img"></div>'
          + '<div class="skeleton skel-line skel-line-wide"></div>'
          + '<div class="skeleton skel-line"></div>'
          + '<div class="skeleton skel-line skel-line-sm"></div>'
          + '<div class="skeleton skel-btn"></div>'
          + '</div>';
      }
      return html;
    }
    function skeletonReviewRows(n) {
      let html = '';
      for (let i = 0; i < (n || 2); i++) {
        html += '<div class="skeleton-review" aria-hidden="true">'
          + '<div class="skeleton skel-line skel-line-wide"></div>'
          + '<div class="skeleton skel-line"></div>'
          + '<div class="skeleton skel-line skel-line-sm"></div>'
          + '</div>';
      }
      return html;
    }
    function skeletonOrderRows(n) {
      let html = '';
      for (let i = 0; i < (n || 3); i++) {
        html += '<div class="skeleton-order-row" aria-hidden="true">'
          + '<div class="skeleton skel-line skel-line-wide"></div>'
          + '<div class="skeleton skel-line"></div>'
          + '</div>';
      }
      return html;
    }
    function skeletonTrackCard() {
      return '<div class="skeleton-track" aria-hidden="true">'
        + '<div class="skeleton skel-line skel-line-wide"></div>'
        + '<div class="skeleton skel-line"></div>'
        + '<div class="skeleton skel-line skel-line-sm"></div>'
        + '</div>';
    }
    // Photos carry .img-skel (shimmer) until they decode. The capture-phase
    // listener catches load/error for every image, and sweepImageSkeletons()
    // covers images that were already cached when they were rendered.
    function sweepImageSkeletons(root) {
      (root || document).querySelectorAll('img.img-skel').forEach(img => {
        if (img.complete) img.classList.remove('img-skel');
      });
    }
    ['load', 'error'].forEach(evt => {
      document.addEventListener(evt, e => {
        const t = e.target;
        if (t && t.tagName === 'IMG' && t.classList.contains('img-skel')) t.classList.remove('img-skel');
      }, true);
    });
    function showGridSkeleton(grid, n) {
      if (!grid) return;
      grid.innerHTML = skeletonProductCards(n);
      grid.setAttribute('aria-busy', 'true');
    }
    function clearGridBusy(grid) {
      if (grid) grid.removeAttribute('aria-busy');
    }

    function getPriceRange(p) {
      if (p.variants && p.variants.length > 1) {
        const ps = p.variants.map(v => v.price);
        return { min: Math.min(...ps), max: Math.max(...ps), isRange: true, onSale: false };
      }
      const base = p.original_price || p.price;
      const sale = (p.on_sale || p.sale_price) && p.sale_price && p.sale_price < base;
      return { min: sale ? p.sale_price : p.price, max: sale ? base : p.price, isRange: false, onSale: !!sale };
    }

    function starsOnlyHtml(r) {
      const pct = Math.max(0, Math.min(5, r || 0)) / 5 * 100;
      const bucket = Math.round(pct / 5) * 5;
      return `<span class="star-rating" title="${(r || 0).toFixed(1)} / 5"><span class="stars-bg">★★★★★</span><span class="stars-fg w-${bucket}">★★★★★</span></span>`;
    }

    function starsHtml(r, count) {
      if (!r || !count || count <= 0) return '';
      return starsOnlyHtml(r) + `<span class="rating-count">${count}</span>`;
    }

    // Real low-stock flag — only rendered when stock_qty is a real number at or below 5.
    function customSizeStockAvailable(p) {
      return !!(p && p.custom_size_enabled && p.in_stock !== false && (p.custom_size_stock_qty == null || Number(p.custom_size_stock_qty) > 0));
    }
    function isAvailable(p) {
      return p.in_stock !== false && (p.stock_qty == null || Number(p.stock_qty) > 0 || customSizeStockAvailable(p));
    }

    // ---------- Per-size / per-(color, size) / custom-size stock ----------
    function sizeQty(p, size, colorId) {
      if (size === CUSTOM_SIZE_TOKEN) {
        return (p.custom_size_stock_qty != null && p.custom_size_stock_qty !== '') ? (Number(p.custom_size_stock_qty) || 0) : null;
      }
      if (p.color_stock_enabled && p.color_size_stock) {
        const cid = colorId || (p.colors && p.colors[0] ? p.colors[0].id : null);
        if (!cid || !p.color_size_stock[cid]) return 0;
        return Object.prototype.hasOwnProperty.call(p.color_size_stock[cid], size) ? (Number(p.color_size_stock[cid][size]) || 0) : 0;
      }
      return (p.size_stock && Object.prototype.hasOwnProperty.call(p.size_stock, size)) ? (Number(p.size_stock[size]) || 0) : null;
    }
    function sizeAvailable(p, size, colorId) {
      if (!isAvailable(p)) return false;
      if (size === CUSTOM_SIZE_TOKEN) return customSizeStockAvailable(p);
      if (p.color_stock_enabled && p.color_size_stock) {
        if (!colorId) {
          return (p.colors || []).some(c => p.color_size_stock[c.id] && (Number(p.color_size_stock[c.id][size]) || 0) > 0);
        }
        return (sizeQty(p, size, colorId) || 0) > 0;
      }
      if (p.size_stock) return (sizeQty(p, size) || 0) > 0;
      return p.stock_qty == null || Number(p.stock_qty) > 0;
    }
    function maxQtyFor(p, size, colorId) {
      if (size === CUSTOM_SIZE_TOKEN) {
        const cq = p.custom_size_stock_qty ?? 99;
        return Math.min(99, Math.max(0, Number(cq) || 0));
      }
      const q = (p.color_stock_enabled && p.color_size_stock)
        ? (sizeQty(p, size, colorId) || 0)
        : (p.size_stock ? (sizeQty(p, size) || 0) : (p.stock_qty ?? 99));
      return Math.min(99, Math.max(0, Number(q) || 0));
    }
    function anySizeAvailable(p) {
      return (p.sizes || []).some(s => sizeAvailable(p, s, null)) || customSizeStockAvailable(p);
    }
    function defaultColorFor(p) {
      if (!p.colors_enabled || !Array.isArray(p.colors) || !p.colors.length) return null;
      if (p.color_stock_enabled && p.color_size_stock) {
        const stocked = p.colors.find(c => (p.sizes || []).some(s => sizeAvailable(p, s, c.id)) || customSizeStockAvailable(p));
        if (stocked) return stocked.id;
      }
      return p.colors_required ? p.colors[0].id : null;
    }
    function defaultDesignFor(p) {
      if (!p.designs_enabled || !Array.isArray(p.designs) || !p.designs.length) return null;
      return p.designs_required ? p.designs[0].id : null;
    }
    function defaultSizeFor(p, colorId) {
      const sizes = (p.sizes && p.sizes.length) ? p.sizes : ['L'];
      const availStd = sizes.find(s => sizeAvailable(p, s, colorId));
      if (availStd) return availStd;
      if (customSizeStockAvailable(p)) return CUSTOM_SIZE_TOKEN;
      return sizes[0];
    }

    // Deterministic image-set resolution matching utils/productOptions.js:
    //   1. design.color_images[colorId]  2. design own images  3. color own images  4. product base images
    function optionEntryImages(entry) {
      if (!entry) return [];
      return [entry.front_image, entry.back_image, ...(Array.isArray(entry.extra_images) ? entry.extra_images : [])].filter(Boolean);
    }
    function resolveGalleryImages(p, colorId, designId) {
      if (!p) return [];
      const color = colorId && Array.isArray(p.colors) ? p.colors.find(c => c.id === colorId) : null;
      const design = designId && Array.isArray(p.designs) ? p.designs.find(d => d.id === designId) : null;
      if (design && color && design.color_images && design.color_images[color.id]) {
        const combo = optionEntryImages(design.color_images[color.id]);
        if (combo.length) return combo;
      }
      if (design) {
        const dImgs = optionEntryImages(design);
        if (dImgs.length) return dImgs;
      }
      if (color) {
        const cImgs = optionEntryImages(color);
        if (cImgs.length) return cImgs;
      }
      return Array.isArray(p.base_images) && p.base_images.length ? p.base_images : (p.images || []);
    }

    function formatItemOptionMeta(it, opts = {}) {
      const parts = [];
      if (it.color) {
        const dot = it.color_hex ? renderColorDotSvg(it.color_hex, 'color-swatch-dot-inline') : '';
        parts.push('Color: ' + dot + esc(it.color));
      }
      if (it.design) parts.push('Design: ' + esc(it.design));
      if (it.custom_size || it.size === CUSTOM_SIZE_TOKEN) {
        const mList = Array.isArray(it.measurements) && it.measurements.length
          ? ' (' + it.measurements.map(m => `${esc(m.label)}: ${esc(m.value)} ${esc(m.unit)}`).join(', ') + ')'
          : '';
        parts.push('Custom size' + mList);
      } else if (it.size) {
        parts.push('Size ' + esc(it.size));
      }
      if (opts.includeFit && it.fit) parts.push(esc(it.fit));
      if (opts.qty != null) parts.push('Qty ' + esc(opts.qty));
      return parts.join(' · ');
    }

    // SVG presentation attributes (`fill`) render under strict CSP `style-src`
    // without needing inline `style="..."` attributes.
    function safeHexFill(hex) {
      const clean = String(hex || '').trim();
      return /^#[0-9A-Fa-f]{6}$/.test(clean) ? clean.toUpperCase() : '#1A1815';
    }
    function renderColorDotSvg(hex, className) {
      const fill = safeHexFill(hex);
      return `<svg class="${esc(className || 'color-swatch-fill')}" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><circle cx="12" cy="12" r="11" fill="${fill}" stroke="rgba(26,24,21,0.22)" stroke-width="1.5"/></svg>`;
    }

    function lowStockBadge(p) {
      const s = p.stock_qty;
      if (s != null && s !== '' && s > 0 && s <= 5) return `<span class="low-stock-flag">Only ${s} left</span>`;
      return '';
    }

    function detailPriceHtml(p) {
      const r = getPriceRange(p);
      if (r.isRange) return 'Rs. ' + fmt(r.min) + ' — Rs. ' + fmt(r.max);
      if (r.onSale) return 'Rs. ' + fmt(r.min) + ' <span class="original">Rs. ' + fmt(r.max) + '</span>';
      return 'Rs. ' + fmt(r.min);
    }

    // ---------- Navigation ----------
    // A category is "live" when it has at least one in-stock product.
    // Graphic Tees, Anime Shirts and Pants always show the shop grid, with
    // an empty state only when no products match. Sold-out items stay listed.
    const COMING_SOON_CATS = ['compression', 'oversized', 'sale'];
    const CATEGORY_NAMES = { 'anime': 'Anime Shirts', 'graphic-tees': 'Graphic Tees', 'pants': 'Pants', 'compression': 'Compression', 'oversized': 'Oversized', 'sale': 'Sale' };
    // The only slugs /collection/xxx accepts. Anything else — including the
    // removed themed pages — is treated like any unknown slug and lands on
    // the full catalog at /collection/all.
    const COLLECTION_FILTERS = ['all', 'new', 'sale', 'anime', 'graphic-tees', 'pants', 'compression', 'oversized'];
    // D1 (CONV-1): published delivery band — the exact fee depends on the
    // city and is confirmed by phone before dispatch, but the customer
    // always sees the bounded range up front instead of "to be confirmed".
    // Published band (D1) — per-city fees live in config.DELIVERY_FEES on the
    // server (F3); the customer-facing contract stays the band + phone call.
    const DELIVERY_FEE_BAND = 'Rs. 250 – Rs. 500';
    // Pakistani mobile numbers: 03XXXXXXXXX, +923XXXXXXXXX or 923XXXXXXXXX
    // (spaces and dashes allowed in the input, stripped before checking).
    const isValidPkMobile = (value) => /^(\+92|92|0)3\d{9}$/.test(String(value || '').replace(/[\s-]/g, ''));
    // F8: the same capitalised titles the server renders for the static pages.
    const STATIC_PAGE_TITLES = {
      'about': 'About | KAGE CULTURE',
      'contact': 'Contact | KAGE CULTURE',
      'shipping': 'Shipping & Delivery | KAGE CULTURE',
      'returns': 'Returns & Refunds | KAGE CULTURE',
      'privacy': 'Privacy Policy | KAGE CULTURE',
      'terms': 'Terms of Service | KAGE CULTURE',
      'custom-stickers': 'Custom Stickers | KAGE CULTURE',
      'tracking': 'Track Your Order | KAGE CULTURE',
      'checkout': 'Checkout | KAGE CULTURE',
      'confirmation': 'Order Confirmed | KAGE CULTURE',
      'account': 'My Account | KAGE CULTURE',
      'reset-password': 'Reset Your Password | KAGE CULTURE',
      'verify-email': 'Verify Your Email | KAGE CULTURE',
      'coming-soon': 'Coming Soon | KAGE CULTURE'
    };
    const titleCaseFallback = (slug) => String(slug || '').replace(/-/g, ' ').trim().replace(/\b\w/g, (c) => c.toUpperCase());
    // Mirrors config.js / admin CATEGORY_OPTIONS for test inspection.
    const CATEGORY_OPTIONS = [
      { value: 'graphic-tees', label: 'Graphic Tees' },
      { value: 'anime', label: 'Anime Shirts' },
      { value: 'pants', label: 'Pants' }
    ];
    window.CATEGORY_OPTIONS = CATEGORY_OPTIONS;
    window.CATEGORY_NAMES = CATEGORY_NAMES;
    window.COMING_SOON_CATS = COMING_SOON_CATS;
    // The Filter panel's Category group is the shop's own taxonomy — the same
    // categories the navbar links to — derived from CATEGORY_OPTIONS so a new
    // category shows up in both places or neither. It used to be a leftover
    // style list (Anime-Inspired / Japanese Art / Typography) that no product
    // ever carried, so every option emptied the grid.
    const FILTER_CATEGORIES = CATEGORY_OPTIONS.map(o => o.value);
    window.FILTER_CATEGORIES = FILTER_CATEGORIES;
    const allFilterCategories = () => new Set(FILTER_CATEGORIES);
    // Every category is permanent: Graphic Tees and Pants show in the nav,
    // the home strip and the footer whether or not they have stock right now.
    // A category that sells out keeps its card and simply opens the normal
    // "No … available right now" empty state, so nothing appears and then
    // vanishes on a later visit.
    // The nodes still carry data-stock-category so a catalog refresh can
    // force them back on if anything ever hides one.
    function syncCollectionVisibility() {
      document.querySelectorAll('[data-stock-category]').forEach(item => {
        if (item.style.display === 'none') item.style.display = '';
      });
    }
    window.syncCollectionVisibility = syncCollectionVisibility;

    // Home page category cards: the admin can add, remove, rename, relink and
    // re-photograph every card from the panel. The markup ships the four
    // bundled defaults; while the API payload agrees with them (same cards,
    // same copy, same links) the static tiles are left exactly as shipped —
    // including the <picture> crops — and only photo overrides are applied.
    // The first structural change rebuilds the strip from the payload. A
    // failed, empty or malformed response keeps what is already on screen.
    // The shipped <picture> markup is the default and is captured once, before
    // any override can replace it, so "reset to default" can put it back
    // exactly — including the WebP sources a custom photo has no crops for.
    const categoryThumbDefaults = {};
    // Per built-in tile: the stock-awareness attribute and DOM id it shipped
    // with, so a rebuilt tile is indistinguishable from the static one.
    const staticTileMeta = {};
    let stripDefaultsCaptured = false;
    let liveStripSignature = null;
    // The circle is 150px wide at >=1024px, 104px at 600-1023px and
    // 88-104px below that (see .cat-thumb in storefront.css). One `sizes`
    // value describes all three without a media-query-per-tile.
    const CATEGORY_TILE_SIZES = '(min-width: 1024px) 150px, 104px';
    // The exact "Explore" arrow the shipped tiles carry.
    const CAT_EXPLORE_SVG = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12h14M12 5l7 7-7 7"/></svg>';

    // What makes two payloads "the same strip": card order, ids, name,
    // description and link. Photos are NOT part of it — a photo swap must not
    // rebuild the DOM; the photo-only pass below handles those in place.
    function catStripSignature(cards) {
      return JSON.stringify((cards || []).map(card => [
        String(card && card.id != null ? card.id : '').trim(),
        String(card && card.label != null ? card.label : '').trim(),
        String(card && card.desc != null ? card.desc : '').trim(),
        String(card && card.href != null ? card.href : '').trim()
      ]));
    }

    // The payload is the full strip state. Anything not plausibly server-shaped
    // (a missing name or link, a non-array, an empty list) is ignored rather
    // than rendered: a bad response must never be able to wipe or garble the
    // category band.
    function isSoundCardPayload(cards) {
      return Array.isArray(cards) && cards.length > 0 && cards.every(card =>
        card && typeof card === 'object'
        && typeof card.id === 'string' && card.id.trim() !== ''
        && typeof card.label === 'string' && card.label.trim() !== ''
        && typeof card.href === 'string' && /^(\/[^\/]|https:\/\/)/i.test(card.href.trim())
      );
    }

    function captureStripDefaults() {
      if (stripDefaultsCaptured) return;
      stripDefaultsCaptured = true;
      const strip = document.getElementById('categoryStrip');
      if (!strip) return;
      const shape = [];
      strip.querySelectorAll('.cat-tile').forEach(tile => {
        const cardId = tile.dataset.cat;
        if (!cardId) return;
        const thumb = tile.querySelector('.cat-thumb');
        if (thumb && !(cardId in categoryThumbDefaults)) categoryThumbDefaults[cardId] = thumb.innerHTML;
        if (!(cardId in staticTileMeta)) {
          staticTileMeta[cardId] = {
            stockCategory: tile.hasAttribute('data-stock-category') ? cardId : null,
            elId: tile.id || null
          };
        }
        const nameEl = tile.querySelector('.cat-name');
        const descEl = tile.querySelector('.cat-desc');
        shape.push([cardId,
          nameEl ? nameEl.textContent.trim() : '',
          descEl ? descEl.textContent.trim() : '',
          (tile.getAttribute('href') || '').trim()]);
      });
      liveStripSignature = JSON.stringify(shape);
    }

    // The uploaded/custom photo <img>, shared by the rebuild and the
    // photo-only path.
    function makeCatPhotoImg(card, fallbackAlt) {
      const img = document.createElement('img');
      img.src = card.image;
      img.alt = card.alt || fallbackAlt || '';
      // Pixel attributes only carry the aspect ratio (CSS forces the circle
      // size); take the real size when the server reports it.
      img.width = Number(card.width) > 0 ? Number(card.width) : 600;
      img.height = Number(card.height) > 0 ? Number(card.height) : 600;
      img.setAttribute('data-cat-photo', '');
      // Uploaded photos are stored at <=600 px with a 300 px variant, so the
      // browser can pick one. `sizes` matches the CSS circle: 150 px from
      // 1024 px up, 104 px below that (88–104 px on phones).
      if (card.srcset) img.setAttribute('srcset', card.srcset);
      img.setAttribute('sizes', CATEGORY_TILE_SIZES);
      img.setAttribute('loading', 'lazy');
      img.setAttribute('decoding', 'async');
      return img;
    }

    // One dynamically built tile — same classes, structure and attributes the
    // shipped markup uses, so the CSS and every layout contract apply
    // unchanged. All admin copy goes through textContent / DOM properties; the
    // only innerHTML is the static Explore arrow.
    function buildCatTile(card) {
      const cardId = String(card.id);
      const a = document.createElement('a');
      a.className = 'cat-tile';
      a.href = String(card.href || '#').trim();
      a.dataset.cat = cardId;
      const meta = staticTileMeta[cardId] || null;
      if (meta && meta.stockCategory) a.dataset.stockCategory = meta.stockCategory;
      if (meta && meta.elId) a.id = meta.elId;
      // Known SPA routes keep client-side navigation; anything else (a custom
      // internal path or an https link) is a normal link the server handles.
      const collectionMatch = /^\/collection\/([a-z0-9-]+)$/.exec(a.getAttribute('href'));
      if (collectionMatch && COLLECTION_FILTERS.includes(collectionMatch[1])) {
        a.dataset.route = 'collection';
        a.dataset.filter = collectionMatch[1];
      } else if (a.getAttribute('href') === '/custom-stickers') {
        a.dataset.route = 'custom-stickers';
      }
      const thumb = document.createElement('span');
      thumb.className = 'cat-thumb';
      if (card.isCustom || !categoryThumbDefaults[cardId]) {
        thumb.appendChild(makeCatPhotoImg(card, card.alt || card.label || ''));
      } else {
        thumb.innerHTML = categoryThumbDefaults[cardId];
        const img = thumb.querySelector('img');
        if (img && card.alt) img.alt = card.alt;
      }
      const info = document.createElement('span');
      info.className = 'cat-info';
      const name = document.createElement('span');
      name.className = 'cat-name';
      name.textContent = card.label || '';
      const desc = document.createElement('span');
      desc.className = 'cat-desc';
      desc.textContent = card.desc || '';
      const shop = document.createElement('span');
      shop.className = 'cat-shop';
      shop.innerHTML = 'Explore <i>' + CAT_EXPLORE_SVG + '</i>';
      info.appendChild(name);
      info.appendChild(desc);
      info.appendChild(shop);
      a.appendChild(thumb);
      a.appendChild(info);
      return a;
    }

    function rebuildCategoryStrip(cards) {
      const strip = document.getElementById('categoryStrip');
      if (!strip) return;
      const frag = document.createDocumentFragment();
      for (const card of cards) {
        if (card && card.id) frag.appendChild(buildCatTile(card));
      }
      strip.innerHTML = '';
      strip.appendChild(frag);
      liveStripSignature = catStripSignature(cards);
    }

    function applyCategoryCardPhotos(cards) {
      if (!isSoundCardPayload(cards)) return; // empty/failed/malformed: keep the screen as-is
      captureStripDefaults();
      if (catStripSignature(cards) !== liveStripSignature) {
        // The strip itself changed (a card was added or removed, or a name,
        // description or link was edited) — rebuild the tiles from the payload.
        rebuildCategoryStrip(cards);
        return;
      }
      // Same strip as what is on screen: photo-only pass over the existing
      // tiles (the original behaviour, extended so a custom card back on its
      // placeholder also swaps its photo).
      const byId = {};
      for (const card of cards) byId[card.id] = card;
      document.querySelectorAll('#categoryStrip .cat-tile').forEach(tile => {
        const cardId = tile.dataset.cat;
        const card = byId[cardId];
        const thumb = tile.querySelector('.cat-thumb');
        if (!card || !thumb) return;

        if (!card.isCustom) {
          const shipped = categoryThumbDefaults[cardId];
          if (shipped) {
            if (!thumb.querySelector('picture')) thumb.innerHTML = shipped;
            const img = thumb.querySelector('img');
            if (img && card.alt) img.alt = card.alt;
          } else {
            // A custom card back on its placeholder: replace the custom photo.
            const existing = thumb.querySelector('img');
            if (!existing || existing.getAttribute('src') !== card.image) {
              thumb.innerHTML = '';
              thumb.appendChild(makeCatPhotoImg(card, card.alt || card.label || ''));
            }
          }
          return;
        }
        // A custom photo replaces the whole element: leaving the <picture> in
        // place would keep the bundled WebP crops on screen instead.
        const source = thumb.querySelector('[data-cat-photo]');
        thumb.innerHTML = '';
        thumb.appendChild(makeCatPhotoImg(card, source ? source.alt : ''));
      });
    }
    window.applyCategoryCardPhotos = applyCategoryCardPhotos;

    // Fired alongside each catalog refresh. Any failure leaves the bundled
    // photos already in the markup untouched — a missing photo is not an error
    // worth telling the shopper about.
    // Boot calls this twice for the same page view (once when the inlined seed
    // paints, once when the API catalog lands), so the two boot calls share one
    // request. Once boot routing has settled, each later refresh asks again —
    // an admin photo swap must not wait for a reload.
    let bootSettled = false;
    let bootCardsFetch = null;
    function nextCardsFetch() {
      return consumeEarlyFetch('/api/category-cards') || fetch('/api/category-cards');
    }
    async function syncCategoryCardPhotos() {
      try {
        let pending;
        if (bootSettled) {
          pending = nextCardsFetch();
        } else {
          if (!bootCardsFetch) bootCardsFetch = nextCardsFetch();
          pending = bootCardsFetch;
        }
        const res = await pending;
        if (!res.ok) { bootCardsFetch = null; return; }
        applyCategoryCardPhotos(await res.json());
      } catch (e) { bootCardsFetch = null; /* keep the bundled photos */ }
    }
    window.syncCategoryCardPhotos = syncCategoryCardPhotos;
    function settleBootCards() { bootSettled = true; bootCardsFetch = null; }
    document.querySelector('.skip-link').addEventListener('click', () => {
      document.getElementById('mainContent').focus({ preventScroll: true });
    });
        let productsLoadedFromApi = false;
    function categoryHasProducts(filter) {
      if (!productsLoadedFromApi) return true;
      return allProducts.some(p => filter === 'sale'
        ? p.on_sale || (p.sale_price && p.sale_price < p.original_price)
        : p.collection === filter);
    }
    function setupComingSoon(filter) {
      const name = CATEGORY_NAMES[filter] || (filter || '').replace(/-/g, ' ').toUpperCase();
      const titleEl = document.getElementById('comingSoonTitle');
      const catEl = document.getElementById('comingSoonCategory');
      const msgEl = document.getElementById('comingSoonMsg');
      const emailEl = document.getElementById('comingSoonEmail');
      if (titleEl) titleEl.textContent = name.toUpperCase() + ' — COMING SOON';
      if (catEl) catEl.value = filter;
      if (msgEl) msgEl.textContent = '';
      if (emailEl) emailEl.value = '';
    }
    let restoringHistory = false;
    // Flipped once the synchronous boot routing AND the async deep-link restore
    // finish. Later navigateTo() calls are user-initiated, so they move focus
    // to the main content (A11Y-4 / FE-M5).
    let bootNavComplete = false;
    function routeFor(page, filter) {
      if (page === 'home') return '/';
      if (page === 'collection') return '/collection/' + encodeURIComponent(filter || 'all');
      if (page === 'product' && currentProduct) return '/product/' + currentProduct.id;
      if (page === 'reset') return location.pathname === '/reset-password' ? location.pathname + location.search : '/reset-password';
      if (page === 'verify') return location.pathname === '/verify-email' ? location.pathname + location.search : '/verify-email';
      return '/' + page;
    }
    function restoreRouteFromLocation() {
      restoringHistory = true;
      try {
        const path = decodeURIComponent(location.pathname);
        if (path === '/') navigateTo('home');
        else if (path.startsWith('/product/')) {
          const id = Number(path.slice('/product/'.length));
          if (Number.isInteger(id) && allProducts.some(p => p.id === id)) openProductDetail(id);
          else navigateTo('not-found');
        } else if (path.startsWith('/collection/')) {
          const slug = path.slice('/collection/'.length);
          if (COLLECTION_FILTERS.includes(slug)) navigateTo('collection', slug);
          else {
            // Unknown or removed collection slugs behave like any unknown
            // collection URL: land on the full catalog at /collection/all.
            history.replaceState(null, '', '/collection/all');
            navigateTo('collection', 'all');
          }
        } else if (path === '/checkout') {
          // Deep link straight into checkout (boot or back/forward). With a
          // cart, render it — the checkout page already disables Place Order
          // for unavailable lines. Without a cart there is nothing to check
          // out, so land on the home page with the (empty) cart drawer open
          // instead of the "Page not found" dead end.
          if (cart.length) navigateTo('checkout');
          else {
            history.replaceState(null, '', '/');
            navigateTo('home', null, { skipHistory: true });
            toggleCart(true);
          }
        } else if (path === '/confirmation') {
          if (lastOrder) navigateTo('confirmation');
          else {
            // No order exists in this browser session — the confirmation page
            // has nothing to show, so land on the home page.
            history.replaceState(null, '', '/');
            navigateTo('home', null, { skipHistory: true });
          }
        } else if (path === '/reset-password') { navigateTo('reset'); initPasswordReset(); }
        else if (path === '/verify-email') { navigateTo('verify'); initEmailVerification(); }
        else if (path === '/account') {
          // A direct visit/bookmark must load the account data too — the page
          // used to sit on "Loading orders…" until the user navigated away and
          // back, which also hid the verify-your-email prompt.
          navigateTo('account');
          if (currentCustomer) loadAccountPage();
        }
        else if (['about','contact','shipping','returns','privacy','terms','tracking','custom-stickers','coming-soon'].includes(path.slice(1))) navigateTo(path.slice(1));
        else navigateTo('not-found');
      } catch (e) { navigateTo('not-found'); }
      finally { restoringHistory = false; }
    }
    window.addEventListener('popstate', restoreRouteFromLocation);

    // ---------- Client-side social meta (SEO-4) ----------
    // The server renders route-specific meta for product/collection URLs
    // (server.js resolveSeoPage); SPA navigations after first load keep the same
    // tags in sync so copied links unfurl correctly. Homepage defaults are
    // constants (NOT boot-captured: a deep-linked boot already carries
    // product/collection meta); content pages and home restore them, matching
    // what the server serves for those routes. Keep this copy identical to the
    // shell <head> — the SEO-4 regression test enforces parity on a '/' boot.
    const HOME_SOCIAL_META = {
      title: 'KAGE CULTURE \u2014 Engineered Fit. Original Art.',
      description: 'KAGE Culture \u2014 Premium streetwear. Anime inspired. Built for everyday. Shop oversized tees and graphic tees.',
      imageAlt: 'KAGE Culture campaign: a model in a white oversized tee printed with EVERYONE, mid-kick in front of a light wall covered in graffiti lettering',
      type: 'website'
    };
    function homeSocialMeta() {
      return { ...HOME_SOCIAL_META, image: defaultSocialImage() };
    }
    // Mirrors server.js COLLECTION_SEO — keep the copy in sync.
    const COLLECTION_SOCIAL = {
      all: { name: 'Shop All', description: 'Shop every KAGE Culture drop: premium streetwear, graphic tees, anime shirts, and pants made for everyday.' },
      new: { name: 'New Arrivals', description: 'Explore the latest KAGE Culture streetwear arrivals, featuring original art and everyday fits.' },
      sale: { name: 'Sale', description: 'Shop limited-time markdowns on KAGE Culture streetwear while selected pieces are still available.' },
      anime: { name: 'Anime Shirts', description: 'Shop anime-inspired shirts with original artwork, premium cotton, and everyday streetwear fits.' },
      'graphic-tees': { name: 'Graphic Tees', description: 'Discover original graphic tees from KAGE Culture, printed on premium cotton for everyday wear.' },
      pants: { name: 'Pants', description: 'Shop relaxed KAGE Culture pants, designed to pair with original graphic tees and streetwear drops.' },
      compression: { name: 'Compression', description: 'Explore KAGE Culture compression streetwear: engineered fits with original art and everyday comfort.' },
      oversized: { name: 'Oversized', description: 'Shop oversized KAGE Culture streetwear with relaxed silhouettes, premium fabrics, and original art.' }
    };
    function setSocialMeta(meta) {
      const set = (attr, key, value) => {
        if (value == null) return;
        const el = document.querySelector(`meta[${attr}="${key}"]`);
        if (el) el.content = value;
      };
      set('name', 'description', meta.description);
      set('property', 'og:type', meta.type);
      set('property', 'og:title', meta.title);
      set('property', 'og:description', meta.description);
      set('property', 'og:image', meta.image);
      set('property', 'og:image:alt', meta.imageAlt);
      set('name', 'twitter:title', meta.title);
      set('name', 'twitter:description', meta.description);
      set('name', 'twitter:image', meta.image);
    }
    function absoluteSocialImage(value) {
      const raw = String(value || '').trim();
      if (!raw) return null;
      try {
        const url = new URL(raw, location.origin + '/');
        return (url.protocol === 'http:' || url.protocol === 'https:') ? url.href : null;
      } catch (_) { return null; }
    }
    function trimSocialDescription(value, fallback) {
      const clean = (v) => String(v || '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
      const text = clean(value) || clean(fallback);
      if (text.length <= 155) return text;
      return text.slice(0, 154).trimEnd() + '\u2026';
    }
    function siteRootForMeta() {
      const configured = document.querySelector('meta[name="site-url"]')?.content || '';
      return /^https?:\/\//i.test(configured) ? configured.replace(/\/+$/, '') : location.origin;
    }
    function defaultSocialImage() {
      return siteRootForMeta() + '/images/og-image.jpg';
    }
    function syncSocialMetaForRoute(page, filter, target) {
      if (target === 'product' && currentProduct) {
        const pName = String(currentProduct.name || '').replace(/\s+/g, ' ').trim() || 'KAGE Culture';
        setSocialMeta({
          title: `${pName} | KAGE CULTURE`,
          description: trimSocialDescription(currentProduct.desc, `Shop ${pName} from KAGE Culture: premium streetwear with original art, made for everyday wear.`),
          image: absoluteSocialImage(currentProduct.images && currentProduct.images[0]) || defaultSocialImage(),
          imageAlt: pName,
          type: 'product'
        });
        return;
      }
      if (page === 'collection') {
        const info = COLLECTION_SOCIAL[filter] || COLLECTION_SOCIAL.all;
        // Newest-first like the catalog API, so the pick approximates the
        // server's newest-with-image choice for the same route.
        const pool = filter === 'sale'
          ? allProducts.filter(p => p.on_sale)
          : (filter === 'all' || filter === 'new') ? allProducts : allProducts.filter(p => p.collection === filter);
        let image = null;
        for (const p of pool) { image = absoluteSocialImage(p.images && p.images[0]); if (image) break; }
        setSocialMeta({
          title: `${info.name} | KAGE CULTURE`,
          description: trimSocialDescription(info.description),
          image: image || defaultSocialImage(),
          imageAlt: `${info.name} by KAGE Culture`,
          type: 'website'
        });
        return;
      }
      setSocialMeta(homeSocialMeta());
    }
    function navigateTo(page, filter, options = {}) {
      document.querySelectorAll('.page').forEach(p => p.classList.remove('active'));
      if (page === 'collection') {
        // Deleted/unknown collection slugs render the full catalog instead of
        // a broken or half-filtered page (matches the deep-link handling above).
        filter = (filter && COLLECTION_FILTERS.includes(filter)) ? filter : 'all';
      }
      const isCollectionRoute = (page === 'collection');
      let target = page;
      if (page === 'collection') {
        if (COMING_SOON_CATS.includes(filter) && !categoryHasProducts(filter)) {
          target = 'coming-soon';
        } else {
          target = 'home';
        }
      }
      if (page === 'account') {
        if (!currentCustomer) { openCustModal(); document.getElementById('page-home').classList.add('active'); return; }
        target = 'account';
      }
      const t = document.getElementById('page-' + target);
      if (!t) { document.getElementById('page-home').classList.add('active'); return; }
      // Move the target page inside <main> so it renders in the correct layout position
      const mainEl = document.querySelector('main');
      if (mainEl && t.parentElement !== mainEl) {
        mainEl.appendChild(t);
      }
      t.classList.add('active');
      if (!restoringHistory && !options.skipHistory) {
        const url = routeFor(page, filter);
        if (url !== location.pathname + location.search) history.pushState(null, '', url);
      }
      // Keep share previews and canonical tags aligned with the visible SPA route.
      const configuredSiteUrl = document.querySelector('meta[name="site-url"]')?.content || '';
      const siteRoot = /^https?:\/\//i.test(configuredSiteUrl) ? configuredSiteUrl.replace(/\/+$/, '') : location.origin;
      const canonicalUrl = siteRoot + location.pathname;
      document.querySelector('link[rel="canonical"]').href = canonicalUrl;
      document.querySelector('meta[property="og:url"]').content = canonicalUrl;
      const collectionTitleName = filter === 'all' ? 'Shop All'
        : filter === 'new' ? 'New Arrivals'
          : (CATEGORY_NAMES[filter] || String(filter || '').replace(/-/g, ' '));
      document.title = isCollectionRoute ? `${collectionTitleName} | KAGE CULTURE`
        : target === 'home' ? 'KAGE CULTURE — Engineered Fit. Original Art.'
          : ((target === 'product' && currentProduct) ? `${String(currentProduct.name || '').replace(/\s+/g, ' ').trim()} | KAGE CULTURE` : (STATIC_PAGE_TITLES[target] || titleCaseFallback(target) + ' | KAGE CULTURE'));
      syncSocialMetaForRoute(page, filter, target);
      window.scrollTo({ top: 0 });
      closeFilterDrawer();
            // Toggle body class for tracking page to disable footer watermark
            document.body.classList.toggle('showing-tracking', target === 'tracking');
      // Deactivate all nav links by default, then activate the matching one
      const navDeactivate = () => document.querySelectorAll('.nav-links a[data-nav]').forEach(a => a.classList.remove('active'));
      if (target !== 'home') {
        // The grid lives inside the home view — every other view hides it.
        shopCollectionMode = false;
        applyShopVisibility();
      }
      if (target === 'home') {
        if (!isCollectionRoute && !options.keepSearch) {
          // Landing on the plain homepage drops any leftover search text.
          document.querySelectorAll('#searchInput, #mobileSearch').forEach(inp => { if (inp) inp.value = ''; });
          searchQuery = '';
        }
        initShop(filter || 'all', { collection: isCollectionRoute });
      } else if (target === 'coming-soon') {
        navDeactivate();
        document.querySelectorAll('.nav-links a[data-nav]').forEach(a => a.classList.toggle('active', a.dataset.nav === filter));
        setupComingSoon(filter);
      } else if (target === 'checkout') {
        navDeactivate();
        if (!cart.length) { navigateTo('home'); return; }
        renderCheckout();
        autofillCheckoutFromAccount();
      } else if (target === 'confirmation') {
        navDeactivate();
        if (lastOrder) renderConfirmation(lastOrder);
      } else if (target === 'custom-stickers') {
        // Brand sections — just show the page, activate nav
        navDeactivate();
        document.querySelectorAll('.nav-links a[data-nav]').forEach(a => a.classList.toggle('active', a.dataset.nav === target));
      } else {
        // Content pages (returns, shipping, terms, privacy, contact, account)
        navDeactivate();
      }
      // User-initiated route changes move keyboard/screen-reader focus to the
      // main content. Boot routing is skipped: stealing focus on load would
      // strand the skip link behind the focused element. Runs last so it wins
      // over drawer focus restoration above.
      if (bootNavComplete) {
        var mainFocus = document.getElementById('mainContent');
        if (mainFocus && mainFocus.focus) mainFocus.focus({ preventScroll: true });
      }
    }

    // ---------- Checkout ----------
    let lastOrder = null;

    function cartPoolKey(p, item) {
      if (item.custom_size || item.size === CUSTOM_SIZE_TOKEN) return `custom:${p.id}`;
      if (p.color_stock_enabled && p.color_size_stock) return `colorSize:${p.id}:${item.color_id || ''}:${item.size}`;
      if (p.size_stock) return `perSize:${p.id}:${item.size}`;
      return `shared:${p.id}`;
    }

    function cartPoolUsedQty(p, item, excludeIndex) {
      const targetKey = cartPoolKey(p, item);
      let used = 0;
      cart.forEach((line, idx) => {
        if (idx === excludeIndex || line.id !== p.id) return;
        if (cartPoolKey(p, line) === targetKey) used += Number(line.qty) || 0;
      });
      return used;
    }

    function cartItemUnavailable(item) {
      const p = allProducts.find(p => p.id === item.id);
      if (!productsLoadedFromApi || !p) return true;
      const isCustom = Boolean(item.custom_size) || item.size === CUSTOM_SIZE_TOKEN;
      if (isCustom && !p.custom_size_enabled) return true;
      if (!isCustom && !(p.sizes || []).includes(item.size)) return true;
      if (p.colors_enabled) {
        if ((p.colors_required || p.color_stock_enabled) && !item.color_id) return true;
        if (item.color_id && !(p.colors || []).some(c => c.id === item.color_id)) return true;
      } else if (item.color_id) {
        return true;
      }
      if (p.designs_enabled) {
        if (p.designs_required && !item.design_id) return true;
        if (item.design_id && !(p.designs || []).some(d => d.id === item.design_id)) return true;
      } else if (item.design_id) {
        return true;
      }
      const sz = isCustom ? CUSTOM_SIZE_TOKEN : item.size;
      const cap = maxQtyFor(p, sz, item.color_id || null);
      const totalPoolUsed = cartPoolUsedQty(p, item, -1);
      return !sizeAvailable(p, sz, item.color_id || null) || item.qty > cap || totalPoolUsed > cap;
    }
    function cartHasUnavailableItems() { return cart.some(cartItemUnavailable); }

    function startCheckout() {
      const d = document.getElementById('cartDrawer');
      if (d.classList.contains('open')) toggleCart();
      if (!productsLoadedFromApi) { showToast('Shop temporarily unavailable. Please retry loading products.'); return; }
      if (!cart.length) { showToast('Your cart is empty.'); return; }
      if (cartHasUnavailableItems()) { showToast('Some items are unavailable. Remove them before checkout.'); return; }
      navigateTo('checkout');
    }

    function autofillCheckoutFromAccount() {
      if (!currentCustomer) return;
      const nameEl = document.getElementById('coName');
      const emailEl = document.getElementById('coEmail');
      const phoneEl = document.getElementById('coPhone');
      const addrEl = document.getElementById('coAddress');
      const cityEl = document.getElementById('coCity');
      const otherCityEl = document.getElementById('coCityOther');
      if (nameEl && !nameEl.value && currentCustomer.name) nameEl.value = currentCustomer.name;
      if (emailEl && !emailEl.value && currentCustomer.email) emailEl.value = currentCustomer.email;
      if (phoneEl && !phoneEl.value && currentCustomer.phone) phoneEl.value = currentCustomer.phone;
      if (addrEl && !addrEl.value && currentCustomer.address) addrEl.value = currentCustomer.address;
      if (cityEl && currentCustomer.city) {
        const match = [...cityEl.options].find(o => o.value && o.value !== '__other__' && o.value.toLowerCase() === String(currentCustomer.city).trim().toLowerCase());
        if (match) cityEl.value = match.value;
        else { cityEl.value = '__other__'; if (otherCityEl) otherCityEl.value = currentCustomer.city; }
        syncOtherCityVisibility();
      }
    }

    // ---------- F12: per-field checkout validation ----------
    const CO_FIELD_IDS = ['coName', 'coEmail', 'coPhone', 'coAddress', 'coCity', 'coCityOther'];
    function fieldErrorEl(id) { return document.getElementById('err-' + id); }
    function setFieldError(id, message) {
      const el = document.getElementById(id);
      const err = fieldErrorEl(id);
      if (!el || !err) return;
      if (message) { err.textContent = message; err.hidden = false; el.setAttribute('aria-invalid', 'true'); }
      else { err.textContent = ''; err.hidden = true; el.removeAttribute('aria-invalid'); }
    }
    function clearFieldErrors() { CO_FIELD_IDS.forEach(id => setFieldError(id, '')); }
    function coCitySelectValue() {
      const sel = document.getElementById('coCity');
      return sel ? sel.value : '';
    }
    function checkoutCityValue() {
      if (coCitySelectValue() === '__other__') {
        const other = document.getElementById('coCityOther');
        return other ? other.value.trim() : '';
      }
      return coCitySelectValue();
    }
    function syncOtherCityVisibility() {
      const wrap = document.getElementById('coCityOtherWrap');
      if (!wrap) return;
      wrap.hidden = coCitySelectValue() !== '__other__';
      if (wrap.hidden) setFieldError('coCityOther', '');
    }
    // Typing in any checkout field clears its inline error immediately.
    CO_FIELD_IDS.forEach(id => {
      const el = document.getElementById(id);
      if (!el) return;
      el.addEventListener('input', () => setFieldError(id, ''));
      el.addEventListener('change', () => setFieldError(id, ''));
    });
    const citySel = document.getElementById('coCity');
    if (citySel) citySel.addEventListener('change', syncOtherCityVisibility);

    function renderCheckout() {
      const wrap = document.getElementById('coItems');
      let sub = 0;
      wrap.innerHTML = cart.map((item) => {
        const unavailable = cartItemUnavailable(item);
        const t = item.price * item.qty; sub += t;
        const meta = formatItemOptionMeta(item, { qty: item.qty });
        return `<div class="co-item">
          <div class="co-item-img"><img src="${esc(item.images && item.images[0] ? item.images[0] : '')}" alt="${esc(item.name)}" width="52" height="60"${srcsetAttr((item.images && item.images[0]) || '')} sizes="52px" loading="lazy" decoding="async" /></div>
          <div class="co-item-info"><div class="co-item-name">${esc(item.name)}</div><div class="co-item-meta">${meta}${unavailable ? ' · Unavailable' : ''}</div></div>
          <div class="co-item-price">Rs. ${t}</div>
        </div>`;
      }).join('');
      document.getElementById('coSubtotal').textContent = 'Rs. ' + fmt(sub);
      document.getElementById('coShipping').textContent = DELIVERY_FEE_BAND + ' (confirmed by phone)';
      document.getElementById('coTotal').textContent = 'Rs. ' + fmt(sub);
      document.getElementById('coPlaceBtn').disabled = !cart.length || cartHasUnavailableItems();
    }


    async function placeOrder() {
      const errEl = document.getElementById('checkoutError');
      errEl.style.display = 'none';
      clearFieldErrors();
      if (!productsLoadedFromApi) { errEl.textContent = 'Shop temporarily unavailable. Please retry loading products.'; errEl.style.display = 'block'; return; }
      if (!cart.length || cartHasUnavailableItems()) {
        errEl.textContent = 'Some items are unavailable. Remove them before checkout.';
        errEl.style.display = 'block';
        return;
      }
      const f = {
        name: document.getElementById('coName').value.trim(),
        email: document.getElementById('coEmail').value.trim(),
        phone: document.getElementById('coPhone').value.trim(),
        address: document.getElementById('coAddress').value.trim(),
        city: checkoutCityValue(),
        notes: document.getElementById('coNotes').value.trim(),
        payment_method: 'cod'
      };
      // F12: every invalid field is marked inline, and the first one takes
      // focus — no more hunting for which of six fields the banner meant.
      const problems = [];
      if (!f.name) problems.push(['coName', 'Please enter your full name.']);
      if (!f.email) problems.push(['coEmail', 'Please enter your email address.']);
      else if (!/^\S+@\S+\.\S+$/.test(f.email)) problems.push(['coEmail', 'Please enter a valid email address.']);
      if (!f.phone) problems.push(['coPhone', 'Please enter your phone number.']);
      else if (!isValidPkMobile(f.phone)) problems.push(['coPhone', 'Enter a valid mobile number, e.g. 0300 1234567.']);
      if (!f.address) problems.push(['coAddress', 'Please enter your delivery address.']);
      if (coCitySelectValue() === '') problems.push(['coCity', 'Select your city, or choose Other and type it in.']);
      else if (coCitySelectValue() === '__other__' && !f.city) problems.push(['coCityOther', 'Please type your city.']);
      if (problems.length) {
        for (const [id, message] of problems) setFieldError(id, message);
        errEl.textContent = 'Please fix the highlighted field' + (problems.length > 1 ? 's' : '') + ' and try again.';
        errEl.style.display = 'block';
        const firstInvalid = document.getElementById(problems[0][0]);
        if (firstInvalid && firstInvalid.focus) firstInvalid.focus();
        if (firstInvalid && firstInvalid.scrollIntoView) firstInvalid.scrollIntoView({ block: 'center' });
        return;
      }
      const btn = document.getElementById('coPlaceBtn');
      setButtonLoading(btn, true, 'Placing order…');
      try {
        const res = await fetch('/api/orders', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            ...f,
            items: cart.map(i => {
              const line = { id: i.id, qty: i.qty, size: i.size };
              if (i.color_id) line.color_id = i.color_id;
              if (i.design_id) line.design_id = i.design_id;
              if (i.custom_size) {
                line.custom_size = true;
                line.measurements = Array.isArray(i.measurements) ? i.measurements : [];
              }
              return line;
            })
          })
        });
        const data = await res.json();
        if (res.ok) {
          lastOrder = data;
          cart = [];
          updateCartUI();
          navigateTo('confirmation');
          // F15 (D2): anonymous purchase event for the Umami Cloud dashboard.
          // Value + currency only — no order number, no PII. No-ops when the
          // owner has not set UMAMI_WEBSITE_ID (window.umami is undefined).
          if (typeof window !== 'undefined' && window.umami && typeof window.umami.track === 'function') {
            window.umami.track('purchase', { value: Math.round(Number(data.total) || 0), currency: 'PKR' });
          }
          announce('Order ' + (data.order_number || '') + ' placed. Thank you for shopping with KAGE Culture.');
        } else {
          const serverError = data.error || 'Could not place the order. Please try again.';
          errEl.textContent = serverError;
          errEl.style.display = 'block';
          const mappedField = /mobile number/i.test(serverError) ? 'coPhone'
            : /email/i.test(serverError) ? 'coEmail'
              : /city/i.test(serverError) ? 'coCity' : null;
          if (mappedField) setFieldError(mappedField, serverError);
        }
      } catch (err) {
        // F12: COD on Pakistani mobile networks — when the API is
        // unreachable the quickest path is WhatsApp, not a prettier error.
        errEl.textContent = 'Connection problem — check your network and try again, or WhatsApp us at +92 322 804 2633 and we will place the order for you.';
        errEl.style.display = 'block';
      }
      setButtonLoading(btn, false);
      btn.disabled = !cart.length || cartHasUnavailableItems();
    }

    function renderConfirmation(order) {
      document.getElementById('confName').textContent = order.customer_name;
      document.getElementById('confNumber').textContent = order.order_number;
      const statusLabels = { pending: 'Pending', awaiting_verification: 'Awaiting Payment Verification', confirmed: 'Confirmed', shipped: 'Shipped', delivered: 'Delivered', cancelled: 'Cancelled' };
      document.getElementById('confStatus').textContent = statusLabels[order.status] || order.status;
      const payLabel = order.payment_method === 'bank' ? 'Bank Transfer' : order.payment_method === 'jazzcash' ? 'JazzCash' : 'Cash on Delivery';
      document.getElementById('confPayment').textContent = order.payment_ref ? `${payLabel} (Ref: ${order.payment_ref})` : payLabel;
      document.getElementById('confAddress').textContent = order.address + ', ' + order.city;
      document.getElementById('confShipping').textContent = order.shipping_pending ? DELIVERY_FEE_BAND + ' (confirmed by phone)' : 'Rs. ' + fmt(order.shipping);
      document.getElementById('confTotal').textContent = 'Rs. ' + fmt(order.total);
      document.getElementById('confItems').innerHTML = (order.items || []).map(it => {
        const meta = formatItemOptionMeta(it);
        return `
        <div class="conf-item">
          <span>${esc(it.name)}${meta ? ' \u00b7 ' + meta : ''} \u00d7 ${it.qty}</span>
          <span>Rs. ${it.total}</span>
        </div>`;
      }).join('');

    }


    function initShop(filter, opts = {}) {
      currentCollectionFilter = filter || 'all';
      visibleCount = GRID_PAGE;
      // Only a collection route (or an active search) surfaces the grid — the
      // plain homepage keeps it hidden.
      shopCollectionMode = opts.collection === true;
      // Opening a category means "this category": the Category checkboxes
      // follow the route, so the panel never claims to be filtering by
      // something the grid is not. On "All" every category stays ticked.
      filterState.cats = routeDefaultCategories();
      syncFiltersToPanels();
      applyShopVisibility();
      const titles = { 'all':'FEATURED DROPS | NEW ARRIVALS','new':'NEW ARRIVALS','anime':'ANIME SHIRTS','graphic-tees':'GRAPHIC TEES','pants':'PANTS','sale':'ON SALE' };
const descs = { 'all':'Every drop, every fit.','new':'Fresh ink, just dropped.','anime':'Anime-inspired art on premium cotton. Each piece is unique — one size, one chance.','graphic-tees':'Original graphic designs on premium cotton.','pants':'Relaxed, everyday fits to match the drops.','sale':'Limited-time markdowns. When it\'s gone, it\'s gone.' };
      document.getElementById('collectionTitle').textContent = titles[filter] || titles.all;
      document.getElementById('collectionDesc').textContent = descs[filter] || '';
      const eb = document.getElementById('shopEyebrow');
      if (eb) eb.textContent = (filter === 'all' || filter === 'new') ? 'Fresh Ink' : 'Curated Drop';
      document.querySelectorAll('.nav-links a[data-nav]').forEach(a => {
        a.classList.toggle('active', a.dataset.nav === currentCollectionFilter);
      });
      renderCollectionGrid();
    }

    // ---------- Filtering ----------
    // The category ticks the current route implies on its own: the category
    // itself on a category page, every category on All/New/Sale. "Is the panel
    // untouched?" is answered against this rather than by a tick count, so a
    // deep link to an empty category still gets the friendly "No pants
    // available right now" state while a narrowed filter gets the generic one.
    function routeDefaultCategories() {
      return FILTER_CATEGORIES.includes(currentCollectionFilter)
        ? new Set([currentCollectionFilter])
        : allFilterCategories();
    }
    function categoryFiltersFollowRoute() {
      // No tick at all is not a narrowing: the list stays as the route left it
      // (this is also the behaviour the category filter has always had).
      if (filterState.cats.size === 0) return true;
      const def = routeDefaultCategories();
      return filterState.cats.size === def.size && [...def].every(c => filterState.cats.has(c));
    }

    function getFilteredProducts() {
      const filter = currentCollectionFilter;
      const hasSearch = searchQuery.trim() !== '';
      let f = [...allProducts];
      if (filter && filter !== 'all' && !hasSearch) {
        if (filter === 'new') f = f.slice(0, 8);
        else if (filter === 'sale') f = f.filter(p => p.on_sale || (p.sale_price && p.sale_price < p.price));
        else if (['anime','graphic-tees','pants'].includes(filter)) f = f.filter(p => p.collection === filter);
      }
      if (hasSearch) {
        const q = searchQuery.trim().toLowerCase();
        f = f.filter(p => [
          p.name,
          p.desc,
          p.fit,
          p.collection,
          CATEGORY_NAMES[p.collection]
        ].filter(Boolean).join(' ').toLowerCase().includes(q));
      }
      if (wishlistOnly) f = f.filter(p => wishlist.has(p.id));
      // Category ticks intersect with the route: on /collection/pants, ticking
      // only "Anime Shirts" honestly finds nothing rather than silently
      // ignoring the route.
      if (filterState.cats.size > 0 && filterState.cats.size < FILTER_CATEGORIES.length) {
        f = f.filter(p => filterState.cats.has(p.collection));
      }
      f = f.filter(p => {
        const r = getPriceRange(p);
        return r.max >= filterState.priceMin && r.min <= filterState.priceMax;
      });
      if (filterState.size) f = f.filter(p => p.sizes && p.sizes.includes(filterState.size));
      const sort = document.getElementById('sortSelect').value;
      if (sort === 'price-low') f.sort((a,b) => getPriceRange(a).min - getPriceRange(b).min);
      else if (sort === 'price-high') f.sort((a,b) => getPriceRange(b).min - getPriceRange(a).min);
      else if (sort === 'newest') f.sort((a,b) => b.id - a.id);
      return f;
    }

    function countActiveFilters() {
      let c = 0;
      // Only ticks that narrow the grid away from what the route shows by
      // itself count — opening Pants is not "two filters active".

      if (filterState.cats.size > 0 && !categoryFiltersFollowRoute()) c += FILTER_CATEGORIES.length - filterState.cats.size;
      if (filterState.priceMin > 0 || filterState.priceMax < 10000) c += 1;
      if (filterState.size) c += 1;
      return c;
    }

    function renderCollectionGrid() {
      const filtered = getFilteredProducts();
      const grid = document.getElementById('collectionGrid');
      clearGridBusy(grid);
      const total = filtered.length;
      visibleCount = Math.max(GRID_PAGE, Math.min(visibleCount, Math.max(total, GRID_PAGE)));
      const pageItems = filtered.slice(0, visibleCount);

      document.getElementById('resultCount').textContent = total + ' result' + (total !== 1 ? 's' : '');
      document.getElementById('filterBadge').textContent = countActiveFilters();

      const progress = total > 0 ? (pageItems.length / total) * 100 : 100;
      document.getElementById('progressFill').style.width = Math.min(100, progress) + '%';
      // "Showing X of Y" doubles as the accessible live status; the same
      // numbers drive the Load more button's visibility.
      document.getElementById('catalogShowing').textContent = total === 0 ? 'Showing 0 of 0' : 'Showing ' + pageItems.length + ' of ' + total;
      const moreAvailable = pageItems.length < total || !catalogExhausted;
      const loadMoreBtn = document.getElementById('loadMoreBtn');
      loadMoreBtn.style.display = moreAvailable && total > 0 ? 'inline-flex' : 'none';
      loadMoreBtn.disabled = false;

      // A category is empty only when there are no matching products.
      // Sold-out products remain browsable, including when every item is sold out.
      const isBrowsingCategory = currentCollectionFilter && ['anime','graphic-tees','pants','sale'].includes(currentCollectionFilter) && !searchQuery.trim() && !wishlistOnly && categoryFiltersFollowRoute() && filterState.priceMin === 0 && filterState.priceMax === 10000 && !filterState.size;
      if (isBrowsingCategory && filtered.length === 0) {
        const name = CATEGORY_NAMES[currentCollectionFilter] || currentCollectionFilter;
        grid.innerHTML = '<div class="no-results"><p>No ' + esc(name.toLowerCase()) + ' available right now.</p><p class="no-results-note">Check back soon for new drops.</p><p class="no-results-action"><button class="btn btn-primary btn-sm" data-route="collection" data-filter="all">Browse all shirts</button></p></div>';
        document.getElementById('resultCount').textContent = '0 results';
        document.getElementById('catalogShowing').textContent = 'Showing 0 of 0';
        document.getElementById('loadMoreBtn').style.display = 'none';
        return;
      }
      if (pageItems.length === 0) {
        grid.innerHTML = '<div class="no-results"><p>No products match your filters.</p><p class="no-results-note">Try adjusting your selections.</p></div>';
        document.getElementById('catalogShowing').textContent = 'Showing 0 of 0';
        document.getElementById('loadMoreBtn').style.display = 'none';
        return;
      }

      // Same cards as the home Best Sellers: one shared renderer (renderProductCard).
      grid.innerHTML = pageItems.map(renderProductCard).join('');
      prioritizeFirstVisibleProductImage(grid);
      requestAnimationFrame(() => sweepImageSkeletons());
    }

    // "Load more" reveals the next GRID_PAGE loaded cards; when everything
    // currently in memory is visible but the server still has pages, the next
    // page is fetched first (and the button reports progress via aria-busy).
    async function loadMore() {
      if (!catalogExhausted && visibleCount >= allProducts.length) {
        const btn = document.getElementById('loadMoreBtn');
        setButtonLoading(btn, true, 'Loading…');
        try { await loadRemainingCatalogPages(); }
        finally { setButtonLoading(document.getElementById('loadMoreBtn'), false); }
      }
      visibleCount += GRID_PAGE;
      renderCollectionGrid();
    }

    // ---------- Search ----------
    // ---------- Desktop header search: icon button opens the field (≥1024px) ----------
    function setDesktopSearch(open) {
      const header = document.getElementById('siteHeader');
      const btn = document.getElementById('searchToggle');
      const input = document.getElementById('searchInput');
      if (!header || !btn || !input) return;
      header.classList.toggle('search-open', open);
      btn.setAttribute('aria-expanded', String(open));
      if (open) input.focus();
    }
    function toggleDesktopSearch() {
      const header = document.getElementById('siteHeader');
      setDesktopSearch(!(header && header.classList.contains('search-open')));
    }
    // One submit path for the desktop field: Enter, the in-field icon and the
    // header search button all land here, so the header re-render, scroll and
    // blur behaviour can never drift between them.
    function submitDesktopSearch(input) {
      if (!input) return;
      onSearchInput(input.value);
      setDesktopSearch(false);
      input.blur();
      if (input.value && input.value.trim()) {
        window.scrollTo({ top: 0, behavior: 'auto' });
      }
    }
    // Escape closes the field when it is empty and returns focus to the icon button
    function searchKeydown(e) {
      if (e.key === 'Enter') {
        e.preventDefault();
        submitDesktopSearch(e.target);
      } else if (e.key === 'Escape' && !e.target.value) {
        setDesktopSearch(false);
        const btn = document.getElementById('searchToggle');
        if (btn) btn.focus();
      }
    }
    function submitMobileSearch(e) {
      if (e) e.preventDefault();
      const input = document.getElementById('mobileSearch');
      const val = input ? input.value : searchQuery;
      onSearchInput(val);
      closeMenu();
      if (input) input.blur();
      if (val && val.trim()) {
        window.scrollTo({ top: 0, behavior: 'auto' });
      }
    }
    function mobileSearchKeydown(e) {
      if (e.key === 'Enter') {
        submitMobileSearch(e);
      } else if (e.key === 'Escape') {
        closeMenu();
      }
    }
    // Blur closes the field when it is empty (focus staying in the header, e.g. on the icon button, keeps it open)
    function searchBlur() {
      setTimeout(() => {
        const header = document.getElementById('siteHeader');
        const input = document.getElementById('searchInput');
        if (!header || !input) return;
        if (!input.value && !header.contains(document.activeElement)) setDesktopSearch(false);
      }, 0);
    }

    function onSearchInput(v) {
      searchQuery = v || '';
      document.querySelectorAll('#searchInput, #mobileSearch').forEach(inp => {
        if (inp && inp.value !== searchQuery) inp.value = searchQuery;
      });
      visibleCount = GRID_PAGE;
      if (searchQuery.trim() && !document.getElementById('page-home').classList.contains('active')) navigateTo('home', null, { keepSearch: true });
      // Typing shows the grid with the results; clearing the box on the plain
      // homepage brings the marketing sections back.
      applyShopVisibility();
      withFullCatalog(renderCollectionGrid);
    }

    // ---------- Wishlist ----------
    function toggleWishlist(id, el) {
      var saved = !wishlist.has(id);
      if (saved) wishlist.add(id); else wishlist.delete(id);
      if (el) {
        el.classList.toggle('active', saved);
        if (saved) {  // pop only when saving, not when unsaving or re-rendering
          el.classList.remove('pop');
          void el.offsetWidth;  // restart the animation on rapid re-saves
          el.classList.add('pop');
        } else {
          el.classList.remove('pop');
        }
      }
      document.getElementById('wishlistCount').textContent = wishlist.size;
      syncBadgeLabel('wishlistNav', wishlist.size, 'Wishlist');
      var wName = (allProducts.find(function (x) { return x.id === id; }) || {}).name || 'Product';
      announce(saved ? 'Saved ' + wName + ' to favourites.' : 'Removed ' + wName + ' from favourites.');
      persistShopState();
      if (wishlistOnly) renderCollectionGrid();
      // Saving a product shows the favourites list so the user sees it was added.
      if (saved) toggleWishlistFilter(true);
    }
    function toggleWishlistFilter(force) {
      var overlay = document.getElementById('wishlistOverlay');
      var drawer = document.getElementById('wishlistDrawer');
      var isOpen = drawer.classList.contains('open');
      var wantOpen = typeof force === 'boolean' ? force : !isOpen;
      if (wantOpen === isOpen) return;
      if (wantOpen && document.getElementById('cartDrawer').classList.contains('open')) toggleCart(false);
      if (isOpen) {
        overlay.classList.remove('open');
        drawer.classList.remove('open');
        document.body.style.overflow = '';
        drawer._previousFocus?.focus();
      } else {
        drawer._previousFocus = document.activeElement;
        drawer.setAttribute('role', 'dialog');
        drawer.setAttribute('aria-modal', 'true');
        drawer.setAttribute('aria-label', 'Favourites');
        document.body.style.overflow = 'hidden';
        overlay.classList.add('open');
        drawer.classList.add('open');
        renderWishlistDrawer();
        setTimeout(() => drawer.querySelector('.cart-close')?.focus(), 100);
      }
    }
    function renderWishlistDrawer() {
      var container = document.getElementById('wishlistItems');
      if (wishlist.size === 0) {
        container.innerHTML = '<div class="cart-empty"><span class="cart-empty-icon" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z"/></svg></span>No favourite picks yet.<br><span class="hint-block-sm">Tap the heart icon on any product to save it here.</span></div>';
        return;
      }
      var html = '';
      wishlist.forEach(function(id) {
        var p = allProducts.find(function(x) { return x.id === id; });
        if (!p) return;
        var img = (p.images && p.images[0]) || p.image || '';
        var available = anySizeAvailable(p);
        html += '<div class="cart-item"><div class="cart-item-image">' + (img ? '<img src="' + esc(img) + '" alt="' + esc(p.name) + '" width="55" height="55"' + srcsetAttr(img) + ' sizes="55px" loading="lazy" decoding="async" />' : '') + '</div><div class="cart-item-info"><h3>' + esc(p.name) + '</h3><div class="cart-item-meta">' + esc(p.fit || '') + (available ? '' : ' · Sold Out — unavailable') + '</div><div class="cart-item-price">Rs. ' + (p.sale_price || p.price) + '</div></div><div class="wishlist-item-actions"><button class="btn btn-sm btn-outline btn-xxs"' + (available ? '' : ' disabled') + ' data-action="quick-add" data-pid="' + p.id + '">' + (available ? 'Add to Cart' : 'Sold Out') + '</button><button class="wishlist-remove-btn" data-action="wishlist-remove" data-pid="' + p.id + '">Remove</button></div></div>';
      });
      container.innerHTML = html;
    }

    // ---------- Quick add ----------
    function quickAdd(id) {
      const p = allProducts.find(x => x.id === id);
      if (!p) return;
      if (!anySizeAvailable(p)) { showToast(p.name + ' is currently out of stock.'); return; }
      const needsDetail = (p.colors_enabled && (p.colors_required || p.color_stock_enabled))
        || (p.designs_enabled && p.designs_required)
        || (!(p.sizes || []).some(s => sizeAvailable(p, s, null)) && customSizeStockAvailable(p));
      if (needsDetail) {
        openProductDetail(p.id);
        return;
      }
      const size = defaultSizeFor(p, null);
      if (addToCart(p, size, 1)) showToast(p.name + ' added to cart (' + size + ')');
    }
    // Screen-reader announcements (A11Y-3): every toast is mirrored into the
    // visually-hidden live region. Clearing first and settling on a timer
    // re-announces even when the same message repeats back-to-back.
    function announce(msg) {
      var el = document.getElementById('srAnnounce');
      if (!el || !msg) return;
      clearTimeout(announce._tm);
      el.textContent = '';
      announce._tm = setTimeout(function () { el.textContent = msg; }, 50);
    }
    function showToast(msg) {
      announce(msg);
      let t = document.getElementById('toast');
      if (!t) {
        t = document.createElement('div');
        t.id = 'toast';
        t.className = 'toast';
        document.body.appendChild(t);
      }
      t.textContent = msg;
      t.classList.add('show');
      clearTimeout(showToast._tm);
      showToast._tm = setTimeout(() => t.classList.remove('show'), 2200);
    }

    // ---------- Newsletter (real API) ----------
    async function subscribeNewsletter(e) {
      e.preventDefault();
      const form = e.target;
      const input = form.querySelector('input[type=email]');
      const msg = form.parentElement.querySelector('.newsletter-msg');
      if (!input || !input.value.trim()) return;
      const btn = form.querySelector('button[type=submit]');
      setButtonLoading(btn, true, 'Subscribing…');
      try {
        const res = await fetch('/api/newsletter', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email: input.value.trim() })
        });
        const data = await res.json().catch(() => ({}));
        if (res.ok) {
          if (msg) {
            msg.textContent = data.message || 'Welcome to the clan! Stay tuned for restock alerts and early drop access.';
            if (data.unsubscribe_url) {
              // Private one-click link (CONTENT-2): shown once, to whoever
              // holds the inbox. Bookmark it — it is the self-service exit.
              const link = document.createElement('a');
              link.href = data.unsubscribe_url;
              link.textContent = 'Private unsubscribe link (bookmark this page to leave anytime)';
              link.classList.add('auth-link-muted');
              msg.appendChild(link);
            }
          }
          input.value = '';
        } else {
          if (msg) msg.textContent = data.error || 'Something went wrong. Try again.';
        }
      } catch (err) {
        if (msg) msg.textContent = 'Connection error. Please try again.';
      } finally {
        setButtonLoading(btn, false);
      }
    }

    async function notifyMe(e) {
      e.preventDefault();
      const email = document.getElementById('comingSoonEmail');
      const cat = document.getElementById('comingSoonCategory');
      const msg = document.getElementById('comingSoonMsg');
      if (!email || !email.value.trim()) return;
      if (msg) { msg.textContent = ''; msg.className = 'coming-soon-msg'; }
      const btn = e.target.querySelector('button[type=submit]');
      setButtonLoading(btn, true, 'Subscribing…');
      try {
        const res = await fetch('/api/coming-soon', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email: email.value.trim(), category: cat ? cat.value : '' })
        });
        const data = await res.json().catch(() => ({}));
        if (res.ok) {
          if (msg) msg.textContent = data.message || "You're on the list! We'll let you know when this drop lands.";
          email.value = '';
        } else {
          if (msg) msg.textContent = data.error || 'Something went wrong. Try again.';
        }
      } catch (err) {
        if (msg) msg.textContent = 'Connection error. Please try again.';
      } finally {
        setButtonLoading(btn, false);
      }
    }

    // ---------- HOMEPAGE SECTION LOADERS ----------

    // ---------- THE product card ----------
    // Every product grid renders its cards through this ONE function: the home
    // Best Sellers and Recently Viewed, the product page's related items and the
    // /collection/* + search grid (#collectionGrid). All of those grids carry the
    // `product-grid` class, so a card has a single markup and a single set of CSS
    // wherever it shows up — change it here and every grid follows.
    function renderProductCard(p) {
      const imgs = (p.images && p.images.length) ? p.images : (p.image ? [p.image] : []);
      const img = imgs[0] || '';
      const range = getPriceRange(p);
      const discount = (range.onSale && range.max > 0)
        ? Math.round((1 - range.min / range.max) * 100)
        : 0;
      // Each amount is its own unit (see .amt / .original / .sale in the CSS), so on a
      // narrow card the price wraps between amounts, never inside one.
      const priceHtml = range.isRange
        ? `<span class="amt">Rs. ${fmt(range.min)} —</span> <span class="amt">Rs. ${fmt(range.max)}</span>`
        : range.onSale
          ? `<span class="original">Rs. ${fmt(range.max)}</span> <span class="sale">Rs. ${fmt(range.min)}</span>`
          : `Rs. ${fmt(range.min)}`;
      const isWishlisted = wishlist && wishlist.has(p.id);
      return `
        <div class="product-card" data-pid="${p.id}" role="link" tabindex="0" data-action="open-product" data-pid="${p.id}" data-key="enter">
          <div class="product-card-image${anySizeAvailable(p) ? '' : ' sold-out'}">
            ${img ? `<img src="${esc(img)}" alt="${esc(p.name)}" class="img-skel" width="600" height="800"${srcsetAttr(img)} sizes="(max-width: 768px) calc((100vw - 40px) / 2), (max-width: 1024px) calc((100vw - 80px) / 3), (max-width: 1279px) calc((100vw - 112px) / 4), 296px" loading="lazy" decoding="async" />` : `<div class="no-image-cell">No Image</div>`}
            <button class="product-wishlist ${isWishlisted ? 'active' : ''}" data-action="toggle-wish" data-pid="${p.id}" aria-label="Wishlist">
              ${HEART_SVG}
            </button>
            ${discount > 0 ? `<span class="product-discount-badge">-${discount}%</span>` : ''}
            ${anySizeAvailable(p) ? lowStockBadge(p) : '<span class="sale-flag">SOLD OUT</span>'}
          </div>
          <div class="product-card-body">
            <h3>${esc(p.name)}</h3>
            <p class="fit-label">${esc(p.fit || p.category || '')}</p>
            <div class="card-rating">${starsHtml(p.rating, p.review_count)}</div>
            <p class="price">
              ${priceHtml}
            </p>
            <button class="quick-view-btn" data-action="open-product" data-pid="${p.id}">Quick View</button>
          </div>
        </div>`;
    }
    function prioritizeFirstVisibleProductImage(grid) {
      if (!grid || !grid.getClientRects().length) return;
      if (/^\/product\//.test(location.pathname) && grid.closest('#page-home')) return;
      const image = [...grid.querySelectorAll('.product-card-image img')].find(candidate => {
        const rect = candidate.getBoundingClientRect();
        return rect.bottom > 0 && rect.top < window.innerHeight;
      });
      if (!image) return;
      image.setAttribute('fetchpriority', 'high');
    }


    // Load Best Sellers (sorted by order count if available, else newest)
    function loadBestSellers() {
      const grid = document.getElementById('bestSellersGrid');
      if (!grid) return;
      clearGridBusy(grid);
      const sorted = [...allProducts].sort((a, b) => {
        const oa = a.order_count || 0;
        const ob = b.order_count || 0;
        if (ob !== oa) return ob - oa;
        const da = a.created_at ? new Date(a.created_at).getTime() : 0;
        const db = b.created_at ? new Date(b.created_at).getTime() : 0;
        return db - da;
      }).slice(0, 8);
      grid.innerHTML = sorted.map(renderProductCard).join('');
      prioritizeFirstVisibleProductImage(grid);
      requestAnimationFrame(() => sweepImageSkeletons());
    }

    // ---------- "What customers say" home strip ----------
    // Up to three real APPROVED reviews (those with an actual comment).
    // Nothing is invented and nothing is a placeholder: with zero approved
    // reviews the endpoint returns [] and the whole section stays hidden.
    async function loadHomeReviews() {
      const section = document.getElementById('sectionHomeReviews');
      const grid = document.getElementById('homeReviewsGrid');
      if (!section || !grid) return;
      try {
        const res = await (consumeEarlyFetch('/api/reviews/featured') || fetch('/api/reviews/featured'));
        const rows = res.ok ? await res.json() : [];
        const items = Array.isArray(rows) ? rows.slice(0, 3) : [];
        if (!items.length) { section.classList.add('is-hidden'); grid.innerHTML = ''; return; }
        grid.innerHTML = items.map(rv => {
          const name = esc(rv.customer_name || 'Verified Buyer');
          const comment = esc(rv.comment || '');
          const rating = Number(rv.rating) || 0;
          const pid = Number(rv.product_id) || 0;
          const productName = esc(rv.product_name || '');
          return `
          <figure class="home-review-card">
            <div class="home-review-stars">${starsOnlyHtml(rating)}</div>
            <blockquote class="home-review-text">${comment}</blockquote>
            <figcaption class="home-review-meta">
              <span class="home-review-name">${name}</span>
              ${pid ? `<button type="button" class="home-review-product" data-action="open-product" data-pid="${pid}">${productName}</button>` : ''}
            </figcaption>
          </figure>`;
        }).join('');
        section.classList.remove('is-hidden');
      } catch (e) {
        section.classList.add('is-hidden');
      }
    }

    // Initialize all homepage sections after products load
    function initHomePageSections() {
      loadBestSellers();
      loadHomeReviews();
      loadRecentlyViewed();
    }

    // ---------- Filter panel (sidebar + drawer share one markup) ----------
    function filterPanelHTML() {
      return `
        <div class="filter-section" data-group="cats">
          <button class="filter-head" type="button" data-action="filter-section"><span>Category</span><span class="chev">▾</span></button>
          <div class="filter-body filter-checkboxes">
            ${CATEGORY_OPTIONS.map(o => `<label class="filter-checkbox"><input type="checkbox" class="fp-cat" value="${esc(o.value)}" /> ${esc(o.label)}</label>`).join('')}
          </div>
        </div>
        <div class="filter-section" data-group="price">
          <h2>Price Range</h2>
          <div class="price-display">
            <span class="price-min-display">Rs. 0</span>
            <span class="price-max-display">Rs. 10,000</span>
          </div>
          <div class="slider-container">
            <div class="slider-track"></div>
            <div class="slider-range"></div>
            <input type="range" class="price-min" min="0" max="10000" value="0" step="50" aria-label="Minimum price" />
            <input type="range" class="price-max" min="0" max="10000" value="10000" step="50" aria-label="Maximum price" />
          </div>
        </div>
        <div class="filter-section" data-group="size">
          <h2>Size</h2>
          <select class="sort-select fp-size" aria-label="Filter by size">
            <option value="">All Sizes</option>
            <option value="S">S</option>
            <option value="M">M</option>
            <option value="L">L</option>
            <option value="XL">XL</option>
            <option value="XXL">XXL</option>
          </select>
        </div>
        <button class="btn btn-outline btn-sm reset-filters-btn" data-action="reset-filters">Reset Filters</button>`;
    }

    function readFiltersFromPanel(panel) {
      filterState.cats = new Set([...panel.querySelectorAll('.fp-cat:checked')].map(cb => cb.value));
      const mn = panel.querySelector('.price-min'), mx = panel.querySelector('.price-max');
      if (mn && mx) { filterState.priceMin = parseInt(mn.value); filterState.priceMax = parseInt(mx.value); }
      const sz = panel.querySelector('.fp-size');
      if (sz) filterState.size = sz.value;
    }

    function updateSliderVisuals(panel) {
      const mn = panel.querySelector('.price-min'), mx = panel.querySelector('.price-max'), r = panel.querySelector('.slider-range');
      if (!mn || !mx || !r) return;
      const min = parseInt(mn.value), max = parseInt(mx.value);
      const tot = parseInt(mn.max) - parseInt(mn.min);
      r.style.left = ((min - parseInt(mn.min)) / tot * 100) + '%';
      r.style.width = ((max - parseInt(mn.min)) / tot * 100 - (min - parseInt(mn.min)) / tot * 100) + '%';
      const mnd = panel.querySelector('.price-min-display'), mxd = panel.querySelector('.price-max-display');
      if (mnd) mnd.textContent = 'Rs. ' + min;
      if (mxd) mxd.textContent = 'Rs. ' + max;
    }

    function syncFiltersToPanels() {
      document.querySelectorAll('.filter-panel').forEach(panel => {
        panel.querySelectorAll('.fp-cat').forEach(cb => cb.checked = filterState.cats.has(cb.value));
        const mn = panel.querySelector('.price-min'), mx = panel.querySelector('.price-max');
        if (mn && mx) { mn.value = filterState.priceMin; mx.value = filterState.priceMax; }
        const sz = panel.querySelector('.fp-size');
        if (sz) sz.value = filterState.size;
        updateSliderVisuals(panel);
      });
    }

    function toggleFilterSection(btn) {
      const sec = btn.closest('.filter-section');
      if (sec) sec.classList.toggle('collapsed');
    }

    function setupFilters() {
      const sidebar = document.getElementById('filterSidebar');
      const drawerBody = document.getElementById('filterDrawerBody');
      if (sidebar) sidebar.innerHTML = filterPanelHTML();
      if (drawerBody) drawerBody.innerHTML = filterPanelHTML();

      document.addEventListener('change', function(e) {
        const panel = e.target.closest('.filter-panel');
        if (!panel) return;
        const t = e.target;
        if (t.classList.contains('fp-cat') || t.classList.contains('fp-size') || t.classList.contains('price-min') || t.classList.contains('price-max')) {
          readFiltersFromPanel(panel);
          syncFiltersToPanels();
          visibleCount = GRID_PAGE;
          withFullCatalog(renderCollectionGrid);
        }
      });
      document.addEventListener('input', function(e) {
        const t = e.target;
        if (t.classList.contains('price-min') || t.classList.contains('price-max')) {
          const panel = t.closest('.filter-panel');
          if (!panel) return;
          const mn = panel.querySelector('.price-min'), mx = panel.querySelector('.price-max');
          if (mn && mx) {
            if (parseInt(mn.value) > parseInt(mx.value)) {
              if (t.classList.contains('price-min')) mn.value = mx.value;
              else mx.value = mn.value;
            }
          }
          updateSliderVisuals(panel);
        }
      });
      const sort = document.getElementById('sortSelect');
      if (sort) sort.addEventListener('change', () => { visibleCount = GRID_PAGE; withFullCatalog(renderCollectionGrid); });
      syncFiltersToPanels();
    }

    function resetFilters() {
      filterState.cats = allFilterCategories();
      filterState.priceMin = 0;
      filterState.priceMax = 10000;
      filterState.size = '';
      filterState.sort = 'featured';
      wishlistOnly = false;
      const wn = document.getElementById('wishlistNav');
      if (wn) wn.classList.remove('active');
      const sort = document.getElementById('sortSelect');
      if (sort) sort.value = 'featured';
      document.querySelectorAll('#searchInput, #mobileSearch').forEach(inp => { if (inp) inp.value = ''; });
      searchQuery = '';
      visibleCount = GRID_PAGE;
      applyShopVisibility();
      syncFiltersToPanels();
      withFullCatalog(renderCollectionGrid);
    }

    // ---------- Filter drawer (mobile) ----------
    function openFilterDrawer() {
      const drawer = document.getElementById('filterDrawer');
      drawer._previousFocus = document.activeElement;
      drawer.setAttribute('role', 'dialog');
      drawer.setAttribute('aria-modal', 'true');
      drawer.setAttribute('aria-label', 'Filter products');
      document.getElementById('filterDrawer').classList.add('open');
      document.getElementById('filterOverlay').classList.add('open');
      document.body.style.overflow = 'hidden';
      const firstInput = drawer.querySelector('input, button, select, [tabindex]');
      if (firstInput) setTimeout(() => firstInput.focus(), 100);
    }
    function closeFilterDrawer() {
      const drawer = document.getElementById('filterDrawer');
      document.getElementById('filterDrawer').classList.remove('open');
      document.getElementById('filterOverlay').classList.remove('open');
      document.body.style.overflow = '';
      if (drawer._previousFocus && drawer._previousFocus.focus) {
        drawer._previousFocus.focus();
      }
    }

    // Detail page
    function renderDetailGallery(p, imgs) {
      detailActiveImages = imgs && imgs.length ? imgs : p.images;
      detailAngle = 0;
      const track = document.getElementById('galleryTrack');
      track.innerHTML = detailActiveImages.map((img, i) => `<img src="${esc(img)}" alt="${esc(p.name)} view ${i + 1}" class="img-skel" width="900" height="1200"${srcsetAttr(img)} sizes="(max-width: 768px) 92vw, (max-width: 1279px) 45vw, 600px" loading="${i > 0 ? 'lazy' : 'eager'}" decoding="async"${i === 0 ? ' fetchpriority="high"' : ''} />`).join('');
      requestAnimationFrame(() => sweepImageSkeletons());
      track.style.transform = 'translateX(0)';
      const dc = document.getElementById('detailDots');
      if (detailActiveImages.length > 1) {
        dc.innerHTML = detailActiveImages.map((_, i) => `<button type="button" class="detail-dot ${i === 0 ? 'active' : ''}" data-idx="${i}" aria-label="Go to image ${i + 1}"></button>`).join('');
        dc.style.display = 'flex';
      } else dc.style.display = 'none';
      const th = document.getElementById('detailThumbnails');
      th.innerHTML = detailActiveImages.map((img, i) => `<div class="detail-thumb ${i === 0 ? 'active' : ''}" role="button" tabindex="0" aria-label="View image ${i + 1}" data-action="detail-angle" data-index="${i}" data-key><img src="${esc(img)}" alt="View ${i + 1}" width="56" height="56"${srcsetAttr(img)} sizes="56px" loading="lazy" decoding="async" /></div>`).join('');
    }

    function setOptionError(id, msg) {
      const el = document.getElementById(id);
      if (!el) return;
      if (msg) {
        el.textContent = msg;
        el.hidden = false;
      } else {
        el.textContent = '';
        el.hidden = true;
      }
    }

    function renderColorPicker(p) {
      const block = document.getElementById('detailColorBlock');
      const picker = document.getElementById('detailColorPicker');
      const label = document.getElementById('detailColorLabel');
      if (!block || !picker || !label) return;
      const colors = p.colors_enabled && Array.isArray(p.colors) ? p.colors : [];
      if (!colors.length) {
        block.hidden = true;
        picker.innerHTML = '';
        label.textContent = '';
        setOptionError('detailColorError', '');
        return;
      }
      block.hidden = false;
      const chosen = colors.find(c => c.id === detailColorId) || null;
      label.textContent = chosen ? chosen.name : ((p.colors_required || p.color_stock_enabled) ? 'Select a color' : 'Optional');
      picker.innerHTML = colors.map(c => {
        const selected = c.id === detailColorId;
        const colorOutOfStock = p.color_stock_enabled && p.color_size_stock
          && !(p.sizes || []).some(s => sizeAvailable(p, s, c.id))
          && !customSizeStockAvailable(p);
        return `<button type="button" class="color-swatch-btn" data-color-id="${esc(c.id)}" aria-pressed="${selected}" aria-label="${esc(c.name)}${colorOutOfStock ? ' (Sold Out)' : ''}" title="${esc(c.name)}${colorOutOfStock ? ' — Sold Out' : ''}"${colorOutOfStock ? ' disabled' : ''}>${renderColorDotSvg(c.hex, 'color-swatch-fill')}</button>`;
      }).join('');
    }

    function renderDesignPicker(p) {
      const block = document.getElementById('detailDesignBlock');
      const picker = document.getElementById('detailDesignPicker');
      const label = document.getElementById('detailDesignLabel');
      if (!block || !picker || !label) return;
      const designs = p.designs_enabled && Array.isArray(p.designs) ? p.designs : [];
      if (!designs.length) {
        block.hidden = true;
        picker.innerHTML = '';
        label.textContent = '';
        setOptionError('detailDesignError', '');
        return;
      }
      block.hidden = false;
      const chosen = designs.find(d => d.id === detailDesignId) || null;
      label.textContent = chosen ? chosen.name : (p.designs_required ? 'Select a design' : 'Optional');
      picker.innerHTML = designs.map(d => {
        const selected = d.id === detailDesignId;
        const thumbSrc = d.thumbnail || d.front_image || '';
        const thumbHtml = thumbSrc ? `<img src="${esc(thumbSrc)}" alt="" width="36" height="36"${srcsetAttr(thumbSrc)} sizes="36px" loading="lazy" decoding="async" />` : '';
        return `<button type="button" class="design-btn" data-design-id="${esc(d.id)}" aria-pressed="${selected}" title="${esc(d.name)}">${thumbHtml}<span>${esc(d.name)}</span></button>`;
      }).join('');
    }

    function renderCustomSizePanel(p) {
      const panel = document.getElementById('detailCustomSizePanel');
      const fieldsEl = document.getElementById('detailCustomFields');
      if (!panel || !fieldsEl) return;
      const show = Boolean(p.custom_size_enabled) && detailSize === CUSTOM_SIZE_TOKEN;
      panel.hidden = !show;
      setOptionError('detailCustomSizeError', '');
      if (!show) {
        fieldsEl.innerHTML = '';
        return;
      }
      const fields = Array.isArray(p.custom_size_fields) ? p.custom_size_fields : [];
      if (!fields.length) {
        fieldsEl.innerHTML = '';
        return;
      }
      fieldsEl.innerHTML = fields.map(f => {
        const inputId = 'customField_' + esc(f.id);
        const errId = 'customFieldErr_' + esc(f.id);
        const val = detailCustomDraft[f.id] !== undefined ? detailCustomDraft[f.id] : '';
        const rangeHint = (f.min != null && f.max != null) ? `${f.min}–${f.max} ${f.unit}`
          : (f.min != null) ? `Min ${f.min} ${f.unit}`
          : (f.max != null) ? `Max ${f.max} ${f.unit}` : '';
        const helperText = [rangeHint, f.helper].filter(Boolean).join(' · ');
        return `<div class="custom-field-wrap">
          <label class="custom-field-label" for="${inputId}">${esc(f.label)} <span class="custom-field-unit">(${esc(f.unit)})${f.required ? ' *' : ''}</span></label>
          <div class="custom-field-input-row">
            <input type="number" step="0.1" inputmode="decimal" id="${inputId}" data-custom-field-id="${esc(f.id)}" value="${esc(val)}"${f.min != null ? ' min="' + esc(f.min) + '"' : ' min="0.1"'}${f.max != null ? ' max="' + esc(f.max) + '"' : ''} placeholder="${f.min != null && f.max != null ? esc(f.min + '–' + f.max) : '0.0'}" aria-describedby="${errId}" />
          </div>
          ${helperText ? `<span class="custom-field-helper">${esc(helperText)}</span>` : ''}
          <span class="custom-field-err" id="${errId}" hidden></span>
        </div>`;
      }).join('');
    }

    function scrollToDetailImage() {
      const media = document.getElementById('detailMainImage');
      if (!media || typeof media.getBoundingClientRect !== 'function') return;
      const rect = media.getBoundingClientRect();
      const headerEl = document.querySelector('.site-header');
      const headerHeight = headerEl && headerEl.offsetHeight ? headerEl.offsetHeight : 80;
      const topClearance = headerHeight + 12;
      const viewHeight = window.innerHeight || document.documentElement.clientHeight || 800;
      if (rect.top < topClearance || rect.top > viewHeight * 0.65) {
        const targetY = Math.max(0, (window.scrollY || window.pageYOffset || 0) + rect.top - topClearance);
        const reduced = typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        try {
          window.scrollTo({ top: targetY, behavior: reduced ? 'auto' : 'smooth' });
        } catch (e) {
          window.scrollTo(0, targetY);
        }
      }
    }

    function selectDetailColor(colorId) {
      if (!currentProduct || !currentProduct.colors_enabled) return;
      const allowToggleOff = !currentProduct.colors_required && !currentProduct.color_stock_enabled;
      const nextColorId = (detailColorId === colorId && allowToggleOff) ? null : colorId;
      detailColorId = nextColorId;
      setOptionError('detailColorError', '');
      if (currentProduct.color_stock_enabled && detailSize !== CUSTOM_SIZE_TOKEN && !sizeAvailable(currentProduct, detailSize, detailColorId)) {
        detailSize = defaultSizeFor(currentProduct, detailColorId);
      }
      detailQty = Math.max(1, Math.min(detailQty, Math.max(1, maxQtyFor(currentProduct, detailSize, detailColorId))));
      document.getElementById('detailQty').textContent = detailQty;
      renderColorPicker(currentProduct);
      renderSizePicker(currentProduct);
      renderDetailGallery(currentProduct, resolveGalleryImages(currentProduct, detailColorId, detailDesignId));
      scrollToDetailImage();
    }

    function selectDetailDesign(designId) {
      if (!currentProduct || !currentProduct.designs_enabled) return;
      const allowToggleOff = !currentProduct.designs_required;
      const nextDesignId = (detailDesignId === designId && allowToggleOff) ? null : designId;
      detailDesignId = nextDesignId;
      setOptionError('detailDesignError', '');
      renderDesignPicker(currentProduct);
      renderDetailGallery(currentProduct, resolveGalleryImages(currentProduct, detailColorId, detailDesignId));
      scrollToDetailImage();
    }

    document.addEventListener('click', (e) => {
      const swatch = e.target.closest('#detailColorPicker .color-swatch-btn');
      if (swatch && !swatch.disabled) selectDetailColor(swatch.dataset.colorId);
      const dBtn = e.target.closest('#detailDesignPicker .design-btn');
      if (dBtn && !dBtn.disabled) selectDetailDesign(dBtn.dataset.designId);
    });
    document.addEventListener('input', (e) => {
      const cf = e.target.closest('#detailCustomFields input[data-custom-field-id]');
      if (!cf) return;
      const fid = cf.dataset.customFieldId;
      detailCustomDraft[fid] = cf.value;
      cf.removeAttribute('aria-invalid');
      const errSpan = document.getElementById('customFieldErr_' + fid);
      if (errSpan) { errSpan.textContent = ''; errSpan.hidden = true; }
      setOptionError('detailCustomSizeError', '');
    });

    function openProductDetail(productId) {
      const p = allProducts.find(x => x.id === productId);
      if (!p) return;
      if (currentProduct && currentProduct.id !== p.id) {
        // A draft rating/order belongs to the previous product, not this one.
        document.querySelector('.review-form').reset();
        resetReviewImages();
        window.resetStarInput();
      }
      // A stale "Thanks for your review" from an earlier visit must not show
      // before any review is submitted on this page view.
      document.getElementById('rvError').style.display = 'none';
      currentProduct = p;
      detailQty = 1;
      detailColorId = defaultColorFor(p);
      detailDesignId = defaultDesignFor(p);
      detailSize = defaultSizeFor(p, detailColorId);
      detailCustomDraft = {};
      detailAngle = 0;
      setOptionError('detailColorError', '');
      setOptionError('detailDesignError', '');
      setOptionError('detailCustomSizeError', '');
      navigateTo('product');
      document.getElementById('detailName').textContent = p.name;
      document.getElementById('detailPrice').innerHTML = detailPriceHtml(p);
      document.getElementById('stickyPrice').textContent = 'Rs. ' + fmt(getPriceRange(p).min);
      document.getElementById('detailDesc').textContent = p.desc;
      document.getElementById('detailUrgency').innerHTML = '';
      applyReviewSettingsToPage(p);
      renderUrgency(p);
      trackRecentlyViewed(p.id);
      renderRelated(p);
      loadReviews(p.id);
      document.getElementById('detailQty').textContent = '1';
      renderDetailGallery(p, resolveGalleryImages(p, detailColorId, detailDesignId));
      renderColorPicker(p);
      renderDesignPicker(p);
      renderSizePicker(p);
      renderDetailTabs(p);
      setupGallerySwipe();
      renderDetailAvailability(p);
      maybeApplyReviewDeepLink(p.id);
    }

    // ----------------------------------------------------------------
    // Review-email deep link: scroll to the review form, open it, prefill the
    // order number (the phone is ALWAYS typed by the customer — POST
    // /api/reviews still verifies order + phone + delivered status). Runs once
    // per product page load, only for the product the link named, and only
    // when reviews can actually be left. Then the URL is cleaned to the
    // canonical product URL so a copy/share/refresh has no personal query.
    // ----------------------------------------------------------------
    let reviewDeepLinkApplied = false;
    function maybeApplyReviewDeepLink(productId) {
      if (!REVIEW_DEEP_LINK || reviewDeepLinkApplied) return;
      if (Number(productId) !== Number(REVIEW_DEEP_LINK.productId)) return;
      if (reviewSettings.reviews_enabled === false) return;
      const wrap = document.querySelector('#reviewsSection .review-form-wrap');
      const form = document.querySelector('#reviewsSection .review-form');
      const orderInput = document.getElementById('rvOrder');
      if (!wrap || !form || !orderInput) return;
      reviewDeepLinkApplied = true;
      const section = document.getElementById('reviewsSection');
      if (section) section.classList.remove('is-hidden');
      wrap.classList.add('review-cta-active');
      orderInput.value = REVIEW_DEEP_LINK.orderNumber;
      const headline = wrap.querySelector('h4');
      if (headline) headline.textContent = 'Leave a Review';
      const note = document.createElement('p');
      note.className = 'review-cta-note';
      note.setAttribute('role', 'status');
      note.textContent = 'Order ' + REVIEW_DEEP_LINK.orderNumber + ' is filled in below. Enter the phone number you ordered with, then tap a star.';
      wrap.insertBefore(note, form);
      // Reveal the form first, then scroll and focus it — on a phone the
      // keyboard would otherwise cover the field it just scrolled to.
      const phoneInput = document.getElementById('rvPhone');
      const target = (phoneInput && reviewSettings.reviews_require_order !== false) ? phoneInput : orderInput;
      if (target && typeof target.focus === 'function') {
        try { target.focus({ preventScroll: true }); } catch (e) { target.focus(); }
      }
      if (wrap.scrollIntoView) wrap.scrollIntoView({ block: 'start' });
      // Canonical, indexable URL from here on: drop ?review=&order=.
      try {
        const clean = routeFor('product');
        if (clean && clean !== location.pathname + location.search) history.replaceState(null, '', clean);
      } catch (e) { /* history is best-effort */ }
    }

    // Fabric & Care / Fit Guide are per product: one <li> per line the admin
    // typed. The shipped markup IS the site's generic copy, so it is captured
    // once before the first product can overwrite a pane — a product with no
    // saved text then falls back to it, and browsing A (custom) then B (plain)
    // restores the default instead of leaking A's text into B.
    let detailTabDefaults = null;
    function renderDetailTabs(p) {
      const ids = ['tab-fabric', 'tab-fit'];
      if (!detailTabDefaults) {
        detailTabDefaults = {};
        for (const id of ids) {
          const pane = document.getElementById(id);
          if (pane) detailTabDefaults[id] = pane.innerHTML;
        }
      }
      const fill = (id, raw) => {
        const pane = document.getElementById(id);
        if (!pane) return;
        const lines = String(raw == null ? '' : raw)
          .split(/\r\n?|\n/)
          .map(line => line.replace(/^\s*[-\u2022*]\s*/, '').trim())
          .filter(Boolean);
        // No saved copy -> the site's generic list, never the last product's.
        pane.innerHTML = lines.length
          ? '<ul>' + lines.map(line => `<li>${esc(line)}</li>`).join('') + '</ul>'
          : (detailTabDefaults[id] || '');
      };
      fill('tab-fabric', p.fabric_care);
      fill('tab-fit', p.fit_guide);
    }

    function renderDetailAvailability(p) {
      // Reflect stock state on both Add-to-Cart buttons (main + sticky bar)
      const mainBtn = document.getElementById('addToCartBtn');
      const stickyBtn = document.querySelector('#stickyCartBar .btn');
      const oos = !anySizeAvailable(p);
      [mainBtn, stickyBtn].forEach(b => {
        if (!b) return;
        b.disabled = oos;
        b.textContent = oos ? 'Sold Out' : 'Add to Cart';
      });
      document.querySelectorAll('#page-product .qty-btn').forEach(b => { b.disabled = oos; });
    }

    function switchDetailAngle(index) {
      const imgs = detailActiveImages.length ? detailActiveImages : (currentProduct ? currentProduct.images : []);
      if (!currentProduct || index < 0 || index >= imgs.length) return;
      detailAngle = index;
      document.getElementById('galleryTrack').style.transform = `translateX(-${index * 100}%)`;
      document.querySelectorAll('#detailDots .detail-dot').forEach((d, i) => d.classList.toggle('active', i === index));
      document.querySelectorAll('#detailThumbnails .detail-thumb').forEach((t, i) => t.classList.toggle('active', i === index));
    }
    // Dot + thumbnail clicks are delegated — dots are real <button>s now (a11y).
    document.addEventListener('click', (e) => {
      const dot = e.target.closest('#detailDots .detail-dot');
      if (dot) switchDetailAngle(parseInt(dot.dataset.idx, 10));
    });

    function detailChangeQty(d) {
      if (!currentProduct || !anySizeAvailable(currentProduct)) return;
      const cap = currentProduct ? Math.max(1, maxQtyFor(currentProduct, detailSize, detailColorId)) : 99;
      detailQty = Math.max(1, Math.min(cap, detailQty + d));
      document.getElementById('detailQty').textContent = detailQty;
    }

    function collectAndValidateDetailOptions(p) {
      let chosenColor = null;
      if (p.colors_enabled && Array.isArray(p.colors) && p.colors.length) {
        if (detailColorId) chosenColor = p.colors.find(c => c.id === detailColorId) || null;
        if (!chosenColor && (p.colors_required || p.color_stock_enabled)) {
          setOptionError('detailColorError', 'Please choose a color.');
          const firstSwatch = document.querySelector('#detailColorPicker .color-swatch-btn:not(:disabled)');
          if (firstSwatch) firstSwatch.focus();
          return { error: 'Please choose a color.' };
        }
      }
      let chosenDesign = null;
      if (p.designs_enabled && Array.isArray(p.designs) && p.designs.length) {
        if (detailDesignId) chosenDesign = p.designs.find(d => d.id === detailDesignId) || null;
        if (!chosenDesign && p.designs_required) {
          setOptionError('detailDesignError', 'Please choose a design.');
          const firstDesign = document.querySelector('#detailDesignPicker .design-btn:not(:disabled)');
          if (firstDesign) firstDesign.focus();
          return { error: 'Please choose a design.' };
        }
      }
      const isCustom = Boolean(p.custom_size_enabled) && detailSize === CUSTOM_SIZE_TOKEN;
      let measurements = null;
      if (isCustom) {
        const fields = Array.isArray(p.custom_size_fields) ? p.custom_size_fields : [];
        measurements = [];
        let firstBadEl = null;
        let firstBadMsg = '';
        for (const f of fields) {
          const inp = document.getElementById('customField_' + f.id);
          const errSpan = document.getElementById('customFieldErr_' + f.id);
          const raw = inp ? inp.value.trim() : String(detailCustomDraft[f.id] || '').trim();
          let fieldErr = '';
          if (!raw) {
            if (f.required) fieldErr = `Enter ${f.label} (${f.unit}).`;
          } else if (!/^\d+(?:\.\d{1,2})?$/.test(raw)) {
            fieldErr = `${f.label} must be a positive number.`;
          } else {
            const num = Number(raw);
            if (!Number.isFinite(num) || num <= 0 || num > 1000) {
              fieldErr = `${f.label} must be between 0.1 and 1000 ${f.unit}.`;
            } else if (f.min != null && num < f.min) {
              fieldErr = `${f.label} must be at least ${f.min} ${f.unit}.`;
            } else if (f.max != null && num > f.max) {
              fieldErr = `${f.label} must be at most ${f.max} ${f.unit}.`;
            } else {
              measurements.push({ id: f.id, label: f.label, value: Math.round(num * 100) / 100, unit: f.unit });
            }
          }
          if (fieldErr) {
            if (inp) inp.setAttribute('aria-invalid', 'true');
            if (errSpan) { errSpan.textContent = fieldErr; errSpan.hidden = false; }
            if (!firstBadEl && inp) firstBadEl = inp;
            if (!firstBadMsg) firstBadMsg = fieldErr;
          } else {
            if (inp) inp.removeAttribute('aria-invalid');
            if (errSpan) { errSpan.textContent = ''; errSpan.hidden = true; }
          }
        }
        if (firstBadMsg) {
          setOptionError('detailCustomSizeError', 'Please check your custom measurements.');
          if (firstBadEl && firstBadEl.focus) firstBadEl.focus();
          return { error: firstBadMsg };
        }
      }
      return {
        color: chosenColor,
        design: chosenDesign,
        custom_size: isCustom,
        measurements
      };
    }

    function detailAddToCart() {
      if (!currentProduct) return;
      const validated = collectAndValidateDetailOptions(currentProduct);
      if (validated.error) {
        showToast(validated.error);
        return;
      }
      addToCart(currentProduct, detailSize, detailQty, validated);
    }

    // Size picker on the product page. One size is shown as plain text unless
    // custom sizing is also enabled; several sizes become selectable buttons.
    function renderSizePicker(p) {
      const block = document.getElementById('detailSizeBlock');
      const picker = document.getElementById('detailSizePicker');
      const note = document.getElementById('detailSizeNote');
      if (!block || !picker || !note) return;
      const sizes = (p.sizes && p.sizes.length) ? p.sizes : ['L'];
      const hasCustom = Boolean(p.custom_size_enabled);
      // Stickers are sold as "One Size" — nothing to choose unless custom size is enabled.
      const oneSizeOnly = !hasCustom && sizes.length === 1 && sizes[0] === 'One Size';
      block.style.display = oneSizeOnly ? 'none' : '';
      if (oneSizeOnly) { picker.innerHTML = ''; note.textContent = ''; renderCustomSizePanel(p); return; }
      if (!hasCustom && sizes.length === 1) {
        picker.innerHTML = `<div class="size-single">${esc(sizes[0])}</div>`;
        note.textContent = sizeAvailable(p, sizes[0], detailColorId) ? 'This is the only size available for this piece.' : 'Sold Out';
        renderCustomSizePanel(p);
        return;
      }
      let buttonsHtml = sizes.map((s, i) => {
        const avail = sizeAvailable(p, s, detailColorId);
        const selected = s === detailSize;
        return `<div class="size-option"><button type="button" class="size-btn${selected ? ' selected' : ''}" data-size="${esc(s)}" aria-pressed="${selected}"${avail ? '' : ' disabled aria-describedby="detailSizeStatus' + i + '"'} title="${avail ? esc(s) : 'Sold out in ' + esc(s)}">${esc(s)}</button><span class="size-stock-status" id="detailSizeStatus${i}">${avail ? '' : 'Sold Out'}</span></div>`;
      }).join('');
      if (hasCustom) {
        const customAvail = customSizeStockAvailable(p);
        const customSelected = detailSize === CUSTOM_SIZE_TOKEN;
        buttonsHtml += `<div class="size-option"><button type="button" class="size-btn size-btn-custom${customSelected ? ' selected' : ''}" data-size="${CUSTOM_SIZE_TOKEN}" aria-pressed="${customSelected}"${customAvail ? '' : ' disabled aria-describedby="detailSizeStatusCustom"'} title="${customAvail ? 'Custom size (made to order)' : 'Custom size sold out'}">Custom size</button><span class="size-stock-status" id="detailSizeStatusCustom">${customAvail ? '' : 'Sold Out'}</span></div>`;
      }
      picker.innerHTML = buttonsHtml;
      const left = sizeQty(p, detailSize, detailColorId);
      if (!anySizeAvailable(p)) {
        note.textContent = 'Sold Out';
      } else if (detailSize === CUSTOM_SIZE_TOKEN) {
        note.textContent = (left != null && left > 0 && left <= 5) ? `Only ${left} custom-sized slot${left === 1 ? '' : 's'} left` : 'Made to your measurements — no extra charge.';
      } else {
        note.textContent = (left != null && left > 0 && left <= 5) ? `Only ${left} left in size ${detailSize}` : '';
      }
      renderCustomSizePanel(p);
    }
    function selectDetailSize(size) {
      if (!currentProduct) return;
      const isCustom = size === CUSTOM_SIZE_TOKEN && currentProduct.custom_size_enabled;
      const isStd = (currentProduct.sizes || []).includes(size);
      if ((!isCustom && !isStd) || !sizeAvailable(currentProduct, size, detailColorId)) return;
      detailSize = size;
      detailQty = Math.max(1, Math.min(detailQty, Math.max(1, maxQtyFor(currentProduct, size, detailColorId))));
      document.getElementById('detailQty').textContent = detailQty;
      renderSizePicker(currentProduct);
    }
    document.addEventListener('click', (e) => {
      const btn = e.target.closest('#detailSizePicker .size-btn');
      if (btn && !btn.disabled) selectDetailSize(btn.dataset.size);
    });

    let lastGallerySwipe = 0; // set after a real swipe so the zoom click is skipped

    // Tap/click the main image to open a full-screen zoom of the current angle.
    function openImageZoomForSrc(src, altText) {
      if (!src) return;
      const overlay = document.getElementById('imageZoomOverlay');
      const img = document.getElementById('zoomImage');
      if (!overlay || !img) return;
      img.src = src;
      img.alt = altText || 'Enlarged image';
      overlay._previousFocus = document.activeElement;
      overlay.hidden = false;
      document.body.style.overflow = 'hidden';
      const closeBtn = overlay.querySelector('.zoom-close');
      if (closeBtn && closeBtn.focus) closeBtn.focus({ preventScroll: true });
    }
    function openImageZoom() {
      if (!currentProduct) return;
      const imgs = detailActiveImages.length ? detailActiveImages : currentProduct.images;
      const src = imgs[detailAngle];
      if (!src) return;
      openImageZoomForSrc(src, currentProduct.name + ' — enlarged view');
    }
    function closeImageZoom() {
      const overlay = document.getElementById('imageZoomOverlay');
      if (!overlay || overlay.hidden) return;
      overlay.hidden = true;
      document.body.style.overflow = '';
      overlay._previousFocus?.focus();
    }
    // Escape (or a tap on the dark backdrop) closes the zoom view.
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') closeImageZoom();
    });

    function setupGallerySwipe() {
      const el = document.getElementById('detailMainImage');
      if (el._swipeSetup) return;
      el._swipeSetup = true;
      let sx = 0, sy = 0, drag = false, ct = 0;
      const tk = document.getElementById('galleryTrack');
      el.addEventListener('touchstart', function(e) {
        const imgs = detailActiveImages.length ? detailActiveImages : (currentProduct ? currentProduct.images : []);
        if (!currentProduct || imgs.length <= 1) return;
        sx = e.touches[0].clientX; sy = e.touches[0].clientY; drag = true;
        ct = -detailAngle * el.offsetWidth; tk.style.transition = 'none';
      }, { passive: true });
      el.addEventListener('touchmove', function(e) {
        if (!drag) return;
        const dx = e.touches[0].clientX - sx, dy = e.touches[0].clientY - sy;
        if (Math.abs(dx) < Math.abs(dy)) return;
        e.preventDefault();
        tk.style.transform = `translateX(${ct + dx}px)`;
      }, { passive: false });
      el.addEventListener('touchend', function(e) {
        if (!drag || !currentProduct) return;
        const imgs = detailActiveImages.length ? detailActiveImages : currentProduct.images;
        drag = false; tk.style.transition = 'transform 0.25s ease';
        const dx = e.changedTouches[0].clientX - sx;
        const th = el.offsetWidth * 0.2;
        let na = detailAngle;
        if (dx < -th && detailAngle < imgs.length - 1) na = detailAngle + 1;
        else if (dx > th && detailAngle > 0) na = detailAngle - 1;
        if (Math.abs(dx) > 10) lastGallerySwipe = Date.now(); // swipe, not a tap
        switchDetailAngle(na);
      }, { passive: true });
      // Tap/click opens the zoom view — suppressed right after a swipe.
      el.addEventListener('click', function () {
        if (Date.now() - lastGallerySwipe < 400) return;
        openImageZoom();
      });
      el.addEventListener('keydown', function (e) {
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openImageZoom(); }
      });
    }

    function switchTab(el) {
      document.querySelectorAll('.tab-header').forEach(t => t.classList.remove('active'));
      el.classList.add('active');
      document.querySelectorAll('.tab-pane').forEach(p => p.classList.remove('active'));
      document.getElementById('tab-' + el.dataset.tab).classList.add('active');
    }

    // ---------- Reviews & Ratings ----------
    let reviewSettings = { reviews_enabled: true, reviews_require_order: true };

    async function fetchReviewSettings() {
      try {
        const res = await fetch('/api/reviews/settings');
        if (res && res.ok) {
          const data = await res.json();
          if (data && typeof data === 'object') {
            if (typeof data.reviews_enabled === 'boolean') reviewSettings.reviews_enabled = data.reviews_enabled;
            if (typeof data.reviews_require_order === 'boolean') reviewSettings.reviews_require_order = data.reviews_require_order;
          }
        }
      } catch (e) { /* keep defaults */ }
      return reviewSettings;
    }

    function applyReviewSettingsToPage(p) {
      const section = document.getElementById('reviewsSection');
      const ratingEl = document.getElementById('detailRating');
      const verifyWrap = document.querySelector('#reviewsSection .review-verify');
      const noteEl = document.querySelector('#reviewsSection .review-form-note');
      const enabled = reviewSettings.reviews_enabled !== false;
      const requireOrder = reviewSettings.reviews_require_order !== false;

      if (section) section.classList.toggle('is-hidden', !enabled);
      if (ratingEl && p) {
        if (!enabled) {
          ratingEl.innerHTML = '';
        } else {
          ratingEl.innerHTML = p.review_count > 0
            ? `${starsOnlyHtml(p.avg_rating)} <span class="rating-avg">${Number(p.avg_rating).toFixed(1)}</span> <span class="rating-count">(${p.review_count} review${p.review_count > 1 ? 's' : ''})</span>`
            : '<span class="review-no">No reviews yet</span>';
        }
      }
      if (verifyWrap) verifyWrap.hidden = !requireOrder;
      if (noteEl) {
        noteEl.innerHTML = requireOrder
          ? 'Only customers with a <strong>delivered</strong> order can review — we verify your order number and phone to keep reviews authentic.'
          : 'Share your thoughts on this piece — no order number needed.';
      }
    }

    // Per-browser token identifying "this reviewer". Sent with review
    // submissions and review fetches so a reviewer instantly sees their OWN
    // pending review (only on this device) while it awaits moderation.
    function getReviewViewerToken() {
      let token = '';
      try { token = localStorage.getItem('kageReviewViewerToken') || ''; } catch (e) { /* private mode */ }
      if (!token) {
        const bytes = new Uint8Array(24);
        if (window.crypto && window.crypto.getRandomValues) window.crypto.getRandomValues(bytes);
        else for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
        token = Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
        try { localStorage.setItem('kageReviewViewerToken', token); } catch (e) { /* private mode */ }
      }
      return token;
    }

    async function loadReviews(productId) {
      const section = document.getElementById('reviewsSection');
      const list = document.getElementById('reviewsList');
      const summary = document.getElementById('reviewSummary');
      if (!section || !list || !summary) return;
      // Skeleton rows while the reviews fetch — the section is revealed
      // immediately so the placeholder is visible, then swapped for real
      // reviews (or the empty state) when the request settles.
      section.classList.remove('is-hidden');
      summary.innerHTML = '<span class="skeleton skel-line skel-line-sm" aria-hidden="true"></span>';
      list.innerHTML = skeletonReviewRows(2);
      list.setAttribute('aria-busy', 'true');
      let reviews = [];
      try {
        const [, res] = await Promise.all([
          fetchReviewSettings(),
          fetch('/api/reviews?product_id=' + encodeURIComponent(productId), {
            headers: { 'X-Viewer-Token': getReviewViewerToken() }
          })
        ]);
        if (res.ok) reviews = await res.json();
      } catch (e) { reviews = []; }
      list.removeAttribute('aria-busy');
      applyReviewSettingsToPage(currentProduct);
      if (reviewSettings.reviews_enabled === false) {
        summary.innerHTML = '';
        list.innerHTML = '';
        return;
      }
      if (!reviews.length) {
        summary.innerHTML = '<span class="review-no">No reviews yet.</span>';
        list.innerHTML = '<p class="text-gray-sm">Be the first to share your experience.</p>';
        return;
      }
      const sorted = [...reviews].sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')));
      list.innerHTML = sorted.map(rv => {
        // A pending review only ever reaches the person who wrote it — flag it
        // so they know it is not public yet.
        const pending = rv.status === 'pending';
        const imgs = Array.isArray(rv.images) ? rv.images.filter(Boolean) : [];
        const imgsHtml = imgs.length ? `<div class="review-images">${imgs.map((url, idx) => `<button type="button" class="review-img-btn" data-action="zoom-review-image" data-src="${esc(url)}" aria-label="View review photo ${idx + 1}"><img src="${esc(url)}" alt="Customer review photo ${idx + 1}" loading="lazy" /></button>`).join('')}</div>` : '';
        return `
        <div class="review-item${pending ? ' pending-own' : ''}">
          <div class="review-head">
            <span class="review-name">${esc(rv.customer_name || 'Verified Buyer')}</span>
            <span class="review-stars">${starsOnlyHtml(Number(rv.rating))}</span>
            ${pending ? '<span class="review-pending-tag" title="Only you can see this review until it is approved">Awaiting approval &middot; only visible to you</span>' : ''}
            <span class="review-date">${esc(String(rv.created_at || '').slice(0, 10))}</span>
          </div>
          ${rv.comment ? `<p class="review-comment">${esc(rv.comment)}</p>` : ''}
          ${imgsHtml}
        </div>`;
      }).join('');
    }

    const MAX_REVIEW_IMAGES = 3;
    const ALLOWED_REVIEW_IMAGE_TYPES = new Set(['image/jpeg', 'image/jpg', 'image/png', 'image/gif', 'image/webp']);
    let selectedReviewImages = [];
    let reviewPreviewUrls = [];

    function clearReviewPreviewUrls() {
      for (const u of reviewPreviewUrls) {
        try { URL.revokeObjectURL(u); } catch (e) { /* ignore */ }
      }
      reviewPreviewUrls = [];
    }

    function renderReviewImagePreviews() {
      const wrap = document.getElementById('rvImagePreviews');
      if (!wrap) return;
      clearReviewPreviewUrls();
      if (!selectedReviewImages.length) {
        wrap.innerHTML = '';
        wrap.classList.add('is-hidden');
        return;
      }
      wrap.classList.remove('is-hidden');
      wrap.innerHTML = selectedReviewImages.map((file, idx) => {
        const url = (typeof URL !== 'undefined' && URL.createObjectURL) ? URL.createObjectURL(file) : '';
        if (url) reviewPreviewUrls.push(url);
        return `<div class="review-photo-thumb">
          ${url ? `<img src="${esc(url)}" alt="Selected photo ${idx + 1}" />` : `<span class="review-photo-name">${esc(file.name || ('Photo ' + (idx + 1)))}</span>`}
          <button type="button" class="review-photo-remove" data-action="remove-review-photo" data-index="${idx}" aria-label="Remove photo ${idx + 1}">&times;</button>
        </div>`;
      }).join('');
    }

    function resetReviewImages() {
      selectedReviewImages = [];
      const input = document.getElementById('rvImages');
      if (input) input.value = '';
      renderReviewImagePreviews();
    }

    function removeReviewPhoto(index) {
      if (index < 0 || index >= selectedReviewImages.length) return;
      selectedReviewImages.splice(index, 1);
      renderReviewImagePreviews();
    }

    // Silently prepares an attached photo before upload (never surfaced to the user).
    async function prepareReviewImageForUpload(file) {
      if (!file || typeof document === 'undefined' || typeof Image === 'undefined') return file;
      if (file.type === 'image/gif') return file;
      try {
        const objectUrl = URL.createObjectURL(file);
        const img = await new Promise((resolve, reject) => {
          const el = new Image();
          el.onload = () => resolve(el);
          el.onerror = () => reject(new Error('decode failed'));
          el.src = objectUrl;
        });
        URL.revokeObjectURL(objectUrl);
        const maxDim = 1200;
        let w = img.naturalWidth || img.width;
        let h = img.naturalHeight || img.height;
        if (!w || !h) return file;
        if (w > maxDim || h > maxDim) {
          const scale = maxDim / Math.max(w, h);
          w = Math.max(1, Math.round(w * scale));
          h = Math.max(1, Math.round(h * scale));
        }
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext && canvas.getContext('2d');
        if (!ctx) return file;
        ctx.drawImage(img, 0, 0, w, h);
        const blob = await new Promise((resolve) => {
          canvas.toBlob((b) => resolve(b), 'image/webp', 0.8);
        });
        if (!blob || !blob.size) return file;
        if (blob.size >= file.size && w === (img.naturalWidth || img.width)) return file;
        const baseName = String(file.name || 'photo').replace(/\.[^.]+$/, '');
        return new File([blob], baseName + '.webp', { type: blob.type || 'image/webp' });
      } catch (e) {
        return file;
      }
    }

    (function bindReviewImageInput() {
      const input = document.getElementById('rvImages');
      if (!input) return;
      input.addEventListener('change', () => {
        const errEl = document.getElementById('rvError');
        const files = Array.from(input.files || []);
        input.value = '';
        if (!files.length) return;
        const valid = files.filter(f => ALLOWED_REVIEW_IMAGE_TYPES.has(String(f.type || '').toLowerCase()));
        if (valid.length < files.length && errEl) {
          errEl.style.color = 'var(--accent)';
          errEl.textContent = 'Only JPEG, PNG, GIF, or WebP images are allowed.';
          errEl.style.display = 'block';
        }
        const remaining = MAX_REVIEW_IMAGES - selectedReviewImages.length;
        if (valid.length > remaining && errEl) {
          errEl.style.color = 'var(--accent)';
          errEl.textContent = `You can attach up to ${MAX_REVIEW_IMAGES} photos.`;
          errEl.style.display = 'block';
        }
        selectedReviewImages = selectedReviewImages.concat(valid.slice(0, Math.max(0, remaining)));
        renderReviewImagePreviews();
      });
    })();

    async function submitReview(e) {
      e.preventDefault();
      const errEl = document.getElementById('rvError');
      if (!currentProduct) return;
      if (reviewSettings.reviews_enabled === false) {
        errEl.style.color = 'var(--accent)';
        errEl.textContent = 'Customer reviews are currently disabled.';
        errEl.style.display = 'block';
        return;
      }
      const selected = document.querySelector('#starInput button[aria-checked="true"]');
      const rating = selected ? Number(selected.dataset.v) : 0;
      const comment = document.getElementById('rvComment').value.trim();
      const order = document.getElementById('rvOrder').value.trim();
      const phone = document.getElementById('rvPhone').value.trim();
      const name = document.getElementById('rvName').value.trim();
      errEl.style.color = 'var(--accent)';
      if (!rating) { errEl.textContent = 'Please select a star rating.'; errEl.style.display = 'block'; return; }
      const requireOrder = reviewSettings.reviews_require_order !== false;
      if ((requireOrder || order || phone) && (!order || !phone)) {
        errEl.textContent = 'Enter the order number and phone from your delivered order.';
        errEl.style.display = 'block';
        return;
      }
      const btn = e.target.querySelector('button[type=submit]');
      setButtonLoading(btn, true, 'Submitting…');
      try {
        let fetchOpts;
        if (selectedReviewImages.length > 0) {
          const fd = new FormData();
          fd.append('product_id', String(currentProduct.id));
          fd.append('order_number', order);
          fd.append('phone', phone);
          fd.append('rating', String(rating));
          fd.append('comment', comment);
          fd.append('name', name);
          fd.append('viewer_token', getReviewViewerToken());
          for (const file of selectedReviewImages) {
            const prepared = await prepareReviewImageForUpload(file);
            fd.append('images', prepared, prepared.name || 'photo.webp');
          }
          fetchOpts = { method: 'POST', body: fd };
        } else {
          fetchOpts = {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ product_id: currentProduct.id, order_number: order, phone, rating, comment, name, viewer_token: getReviewViewerToken() })
          };
        }
        const res = await fetch('/api/reviews', fetchOpts);
        const data = await res.json().catch(() => ({}));
        if (res.ok) {
          // Adopt the server's token if it minted one (e.g. first review
          // from a browser with storage disabled) so later fetches still
          // match the reviews this device submitted.
          if (data.viewer_token) { try { localStorage.setItem('kageReviewViewerToken', data.viewer_token); } catch (e2) { /* private mode */ } }
          e.target.reset();
          resetReviewImages();
          window.resetStarInput();
          errEl.style.color = '#1a7f37';
          errEl.textContent = data.message || 'Thanks for your review!';
          errEl.style.display = 'block';
          // Re-fetch immediately so the new review shows up for this person
          // right away — auto-approved (4–5★) for everyone, pending ones at
          // least for the author.
          loadReviews(currentProduct.id);
        } else {
          errEl.textContent = data.error || 'Something went wrong. Please try again.';
          errEl.style.display = 'block';
        }
      } catch (err) {
        errEl.textContent = 'Connection error. Please try again.';
        errEl.style.display = 'block';
      }
      setButtonLoading(btn, false);
    }

    // Star picker for the review form. ONE value drives the fill — the
    // committed rating, or a live preview while a pointer is down/hovering —
    // so the row always lights continuously from star 1 up to that value
    // (press-hold/drag on touch previews 1..N, release commits N). Stars are
    // a radiogroup: arrow keys move the selection, each star is a 44×44
    // target, and per-star :hover never paints on touch devices.
    (function () {
      const wrap = document.getElementById('starInput');
      if (!wrap) return;
      const stars = Array.from(wrap.querySelectorAll('button[data-v]'));
      let selected = 0; // committed rating
      let preview = 0;  // transient value while pointer is down or hovering
      let holding = false;
      let lastPointerSelect = 0;

      function render() {
        const fill = preview || selected;
        stars.forEach((b, i) => {
          b.classList.toggle('lit', i < fill);
          b.setAttribute('aria-checked', String(i + 1 === selected));
          // Roving tabindex: the selected star (or the first) receives Tab.
          b.tabIndex = (selected ? i + 1 === selected : i === 0) ? 0 : -1;
        });
      }
      // Which star a horizontal pointer position maps to (1..5).
      function starFromX(x) {
        for (let i = stars.length - 1; i >= 0; i--) {
          if (x >= stars[i].getBoundingClientRect().left) return i + 1;
        }
        return 1;
      }
      function commit(v) {
        selected = Math.max(0, Math.min(5, v));
        preview = 0;
        render();
      }

      wrap.addEventListener('pointerdown', (e) => {
        if (!e.target.closest('button[data-v]')) return;
        holding = true;
        if (wrap.setPointerCapture) { try { wrap.setPointerCapture(e.pointerId); } catch (err) {} }
        preview = starFromX(e.clientX);
        render();
        e.preventDefault(); // stop text selection / synthetic mouse events
      });
      wrap.addEventListener('pointermove', (e) => {
        if (holding) { preview = starFromX(e.clientX); render(); return; }
        if (e.pointerType === 'mouse') { preview = starFromX(e.clientX); render(); }
      });
      wrap.addEventListener('pointerup', (e) => {
        if (!holding) return;
        holding = false;
        if (preview) commit(preview); else render();
        lastPointerSelect = Date.now();
        const target = stars[Math.max(0, selected - 1)];
        if (target && target.focus) target.focus({ preventScroll: true });
      });
      // Cancel the preview when the gesture is interrupted or the pointer
      // leaves without committing.
      wrap.addEventListener('pointercancel', () => { holding = false; preview = 0; render(); });
      wrap.addEventListener('pointerleave', () => { if (!holding) { preview = 0; render(); } });

      // Keyboard / assistive-tech activation (Enter/Space fire click).
      wrap.addEventListener('click', (e) => {
        const star = e.target.closest('button[data-v]');
        if (!star) return;
        if (Date.now() - lastPointerSelect < 500) return; // pointer flow already committed
        commit(Number(star.dataset.v));
      });
      wrap.addEventListener('keydown', (e) => {
        let next = null;
        if (e.key === 'ArrowRight' || e.key === 'ArrowDown') next = Math.min(5, (selected || 0) + 1);
        else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') next = Math.max(1, (selected || 5) - 1);
        else if (e.key === 'Home') next = 1;
        else if (e.key === 'End') next = 5;
        else return;
        e.preventDefault();
        commit(next);
        const target = stars[next - 1];
        if (target && target.focus) target.focus({ preventScroll: true });
      });

      window.resetStarInput = function () {
        selected = 0; preview = 0; holding = false;
        render();
      };
      render();
    })();


    // ---------- Related products ("You might also like") ----------
    function getRelatedProducts(p, n) {
      n = n || 4;
      const others = allProducts.filter(x => x.id !== p.id);
      const sameCol = others.filter(x => x.collection === p.collection);
      const rank = (arr) => arr.slice().sort((a, b) =>
        Math.abs((a.price || 0) - (p.price || 0)) - Math.abs((b.price || 0) - (p.price || 0)));
      const out = [];
      const used = new Set();
      for (const x of rank(sameCol.length ? sameCol : others)) {
        if (out.length >= n) break;
        if (!used.has(x.id)) { out.push(x); used.add(x.id); }
      }
      if (out.length < n) {
        for (const x of rank(others)) {
          if (out.length >= n) break;
          if (!used.has(x.id)) { out.push(x); used.add(x.id); }
        }
      }
      return out.slice(0, n);
    }

    function renderRelated(p) {
      const grid = document.getElementById('relatedGrid');
      const section = document.getElementById('sectionRelated');
      if (!grid || !section) return;
      const rel = getRelatedProducts(p, 4);
      // Hide the whole section (padding included) when there is nothing to show.
      if (!rel.length) { section.style.display = 'none'; return; }
      section.style.display = '';
      grid.innerHTML = rel.map(renderProductCard).join('');
    }

    // ---------- Recently viewed (session localStorage) ----------
    function trackRecentlyViewed(id) {
      try {
        let arr = [];
        try { arr = JSON.parse(localStorage.getItem('kageRv') || '[]'); } catch (e2) {}
        arr = [id, ...arr.filter(x => String(x) !== String(id))].slice(0, 8);
        localStorage.setItem('kageRv', JSON.stringify(arr));
      } catch (e) {}
    }

    function loadRecentlyViewed() {
      const section = document.getElementById('sectionRecentlyViewed');
      const grid = document.getElementById('recentlyViewedGrid');
      if (!section || !grid) return;
      let arr = [];
      try { arr = JSON.parse(localStorage.getItem('kageRv') || '[]'); } catch (e) {}
      const items = arr.map(id => allProducts.find(x => String(x.id) === String(id))).filter(Boolean);
      if (!items.length) { section.style.display = 'none'; return; }
      // Exclude products already shown in Best Sellers so the section isn't redundant.
      const bsGrid = document.getElementById('bestSellersGrid');
      if (bsGrid) {
        const bsIds = new Set();
        bsGrid.querySelectorAll('[data-pid]').forEach(el => bsIds.add(String(el.dataset.pid)));
        // Fallback: derive best-seller ids from the same sort used in loadBestSellers().
        if (!bsIds.size && allProducts.length) {
          const sorted = [...allProducts].sort((a, b) => {
            const oa = a.order_count || 0, ob = b.order_count || 0;
            if (ob !== oa) return ob - oa;
            const da = a.created_at ? new Date(a.created_at).getTime() : 0;
            const db = b.created_at ? new Date(b.created_at).getTime() : 0;
            return db - da;
          }).slice(0, 8);
          sorted.forEach(p => bsIds.add(String(p.id)));
        }
        const fresh = items.filter(p => !bsIds.has(String(p.id)));
        if (!fresh.length) { section.style.display = 'none'; return; }
        section.classList.remove('is-hidden');
        grid.innerHTML = fresh.map(renderProductCard).join('');
        return;
      }
      section.classList.remove('is-hidden');
      grid.innerHTML = items.map(renderProductCard).join('');
    }

    // ---------- Stock urgency (real inventory only) ----------
    function renderUrgency(p) {
      const el = document.getElementById('detailUrgency');
      if (!el) return;
      const bits = [];
      const s = p.stock_qty;
      if (anySizeAvailable(p) && s != null && s !== '' && s > 0 && s <= 5) bits.push(`<span class="urgency-low">🔥 Only ${s} left in stock</span>`);
      // The "N sold" popularity bit is intentionally not rendered (owner
      // request, 2026-12-02) — only the genuine low-stock warning shows here.
      el.innerHTML = bits.join(' ');
    }

    // ---------- Order tracking ----------
    function goTrackOrder() {
      navigateTo('tracking');
      if (lastOrder) document.getElementById('trkNumber').value = lastOrder.order_number;
    }

    async function trackOrder(e) {
      e.preventDefault();
      const err = document.getElementById('trkError');
      const result = document.getElementById('trkResult');
      err.style.display = 'none';
      const number = document.getElementById('trkNumber').value.trim();
      const phone = document.getElementById('trkPhone').value.trim();
      if (!number || !phone) {
        err.textContent = 'Please enter both your order number and phone number.';
        err.style.display = 'block';
        return;
      }
      const btn = e.target.querySelector('button[type=submit]');
      setButtonLoading(btn, true, 'Tracking…');
      result.innerHTML = skeletonTrackCard();
      result.style.display = 'block';
      result.setAttribute('aria-busy', 'true');
      try {
        // F16: POST body (the global fetch wrapper attaches X-CSRF-Token) —
        // order number and phone stay out of URLs and logs.
        const res = await fetch('/api/orders/track', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ number, phone })
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          err.textContent = data.error || 'Could not find that order. Please check and try again.';
          err.style.display = 'block';
          result.style.display = 'none';  // don't leave a previous order's details on screen
          return;
        }
        renderTracking(data);
      } catch (err2) {
        err.textContent = 'Connection error. Please try again.';
        err.style.display = 'block';
        result.style.display = 'none';
      } finally {
        result.removeAttribute('aria-busy');
        setButtonLoading(btn, false);
        btn.disabled = false;  // was skipped on the !res.ok path — one failed lookup bricked the button
      }
    }

    // Human-readable status labels — the admin/backend statuses shown to
    // customers. `awaiting_verification` gets its own copy so customers who
    // paid via JazzCash/bank understand what's happening instead of seeing
    // "Pending" forever; cancelled shows as a red badge, not a timeline.
    const TRACK_STATUS_LABELS = {
      pending: 'Pending',
      awaiting_verification: 'Verifying payment',
      confirmed: 'Confirmed',
      shipped: 'Shipped',
      delivered: 'Delivered',
      cancelled: 'Cancelled'
    };

    function renderTracking(o) {
      // Cancelled orders have no journey — show a clear terminal state instead
      // of an active "Pending" timeline (old bug: indexOf → -1 → clamped to 0).
      if (o.status === 'cancelled') {
        document.getElementById('trkResult').innerHTML = `
          <div class="track-result">
            <div class="track-top">
              <strong>Order ${esc(o.order_number)}</strong>
              <span class="track-status track-status-cancelled">Cancelled</span>
            </div>
            <div class="track-details">
              <div><span>Placed</span><span>${esc(formatTrackDate(o.created_at))}</span></div>
              <div><span>Delivery charge</span><span>${o.status === 'cancelled' ? 'Not charged' : o.shipping_pending ? DELIVERY_FEE_BAND + ' (confirmed by phone)' : 'Rs. ' + fmt(o.shipping)}</span></div>
              <div><span>${o.shipping_pending || o.status === 'cancelled' ? 'Total (before delivery)' : 'Total'}</span><span>Rs. ${o.total}</span></div>
            </div>
            <div class="track-items">${(o.items || []).map(it => {
              const meta = formatItemOptionMeta(it);
              return `
              <div class="conf-item">
                <span>${esc(it.name)}${meta ? ' · ' + meta : ''} × ${it.qty}</span>
                <span>Rs. ${it.total}</span>
              </div>`;
            }).join('')}</div>
            <p class="track-help">This order was cancelled. If you weren't expecting this or have questions about a refund, WhatsApp us at +92 322 804 2633 with your order number.</p>
          </div>`;
        document.getElementById('trkResult').style.display = 'block';
        return;
      }
      const steps = ['pending', 'confirmed', 'shipped', 'delivered'];
      // Payment-first orders (JazzCash/bank) sit in `awaiting_verification`
      // before `confirmed` — without this they clamped to 0 and rendered as
      // an active "Pending" step.
      const idx = o.status === 'awaiting_verification' ? 1 : Math.max(0, steps.indexOf(o.status));
      const stepLabel = (s) => TRACK_STATUS_LABELS[s] || s;
      const timeline = steps.map((s, i) => `
        <div class="track-step ${i < idx ? 'done' : ''} ${i === idx ? 'active' : ''}">
          <span class="track-dot">${i <= idx ? '✓' : ''}</span>
          <span class="track-label">${stepLabel(s)}</span>
        </div>`).join('');
      const items = (o.items || []).map(it => {
        const meta = formatItemOptionMeta(it);
        return `
        <div class="conf-item">
          <span>${esc(it.name)}${meta ? ' · ' + meta : ''} × ${it.qty}</span>
          <span>Rs. ${it.total}</span>
        </div>`;
      }).join('');
      document.getElementById('trkResult').innerHTML = `
        <div class="track-result">
          <div class="track-top">
            <strong>Order ${esc(o.order_number)}</strong>
            <span class="track-status">${esc(TRACK_STATUS_LABELS[o.status] || o.status)}</span>
            ${o.status === 'awaiting_verification' ? '<p class="track-help mt-4px">We\'re verifying your payment — this usually takes a few hours. You\'ll get a confirmation email once it\'s confirmed.</p>' : ''}
          </div>
          <div class="track-timeline">${timeline}</div>
          <div class="track-details">
            <div><span>Placed</span><span>${esc(formatTrackDate(o.created_at))}</span></div>
            <div><span>Payment</span><span>${o.payment_method === 'bank' ? 'Bank Transfer' : o.payment_method === 'jazzcash' ? 'JazzCash' : 'Cash on Delivery'}</span></div>
            <div><span>Delivery charge</span><span>${o.status === 'cancelled' ? 'Not charged' : o.shipping_pending ? DELIVERY_FEE_BAND + ' (confirmed by phone)' : 'Rs. ' + fmt(o.shipping)}</span></div>
              <div><span>${o.shipping_pending || o.status === 'cancelled' ? 'Total (before delivery)' : 'Total'}</span><span>Rs. ${o.total}</span></div>
          </div>
          <div class="track-items">${items}</div>
          <p class="track-help">${o.shipping_pending ? 'Delivery is ' + DELIVERY_FEE_BAND + ' depending on your city and is confirmed by phone before dispatch. ' : ''}Questions about your order? WhatsApp us at +92 322 804 2633 with your order number.</p>
        </div>`;
      document.getElementById('trkResult').style.display = 'block';
    }

    // "2026-09-25 09:41:12" (UTC, DB format) → "25 Sep 2026, 2:41 pm" in the
    // visitor's local time. DB times are UTC (ISO with T→space swap).
    function formatTrackDate(dbTime) {
      if (!dbTime) return '';
      const d = new Date(String(dbTime).replace(' ', 'T') + 'Z');
      if (isNaN(d.getTime())) return String(dbTime);  // fall back to raw
      return d.toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' });
    }

    // Cart
    function cartLineKey(id, size, opts = {}) {
      const cid = opts.color_id || (opts.color && opts.color.id) || '';
      const did = opts.design_id || (opts.design && opts.design.id) || '';
      const isCustom = Boolean(opts.custom_size) || size === CUSTOM_SIZE_TOKEN;
      const mKey = isCustom && Array.isArray(opts.measurements)
        ? opts.measurements.map(m => `${m.id || m.label}:${m.value}`).join('|')
        : '';
      return `${id}::${isCustom ? CUSTOM_SIZE_TOKEN : size}::${cid}::${did}::${mKey}`;
    }

    function addToCart(product, size, qty, opts = {}) {
      if (!productsLoadedFromApi) { showToast('Shop temporarily unavailable. Please retry loading products.'); return false; }
      if (!isAvailable(product)) { showToast(product.name + ' is currently out of stock.'); return false; }
      const chosenColor = opts.color || null;
      const chosenDesign = opts.design || null;
      const colorId = chosenColor ? chosenColor.id : (opts.color_id || null);
      const designId = chosenDesign ? chosenDesign.id : (opts.design_id || null);
      const isCustom = Boolean(opts.custom_size) || size === CUSTOM_SIZE_TOKEN;
      const effectiveSize = isCustom ? CUSTOM_SIZE_TOKEN : size;
      if (!sizeAvailable(product, effectiveSize, colorId)) {
        showToast(product.name + ' is sold out in ' + (isCustom ? 'custom size' : 'size ' + size) + '.');
        return false;
      }
      const cap = maxQtyFor(product, effectiveSize, colorId);
      const candidateItem = {
        id: product.id,
        size: effectiveSize,
        color_id: colorId,
        design_id: designId,
        custom_size: isCustom,
        measurements: isCustom && Array.isArray(opts.measurements) ? opts.measurements : null
      };
      const lineSignature = cartLineKey(product.id, effectiveSize, candidateItem);
      const existingIdx = cart.findIndex(i => cartLineKey(i.id, i.size, i) === lineSignature);
      const poolOthers = cartPoolUsedQty(product, candidateItem, existingIdx);
      const e = existingIdx >= 0 ? cart[existingIdx] : null;
      if (e) {
        if (poolOthers + e.qty + qty > cap) { showToast('Not enough stock available.'); return false; }
        e.qty += qty;
      } else {
        if (poolOthers + qty > cap) { showToast('Not enough stock available.'); return false; }
        const resolvedImgs = resolveGalleryImages(product, colorId, designId);
        cart.push({
          ...product,
          images: resolvedImgs.length ? resolvedImgs : product.images,
          size: effectiveSize,
          qty: Math.min(99, qty),
          color_id: colorId,
          color: chosenColor ? chosenColor.name : (opts.color_name || null),
          color_hex: chosenColor ? chosenColor.hex : null,
          design_id: designId,
          design: chosenDesign ? chosenDesign.name : (opts.design_name || null),
          custom_size: isCustom,
          measurements: isCustom && Array.isArray(opts.measurements) ? opts.measurements : null
        });
      }
      updateCartUI();
      const summaryBits = [
        chosenColor ? chosenColor.name : null,
        chosenDesign ? chosenDesign.name : null,
        isCustom ? 'Custom size' : effectiveSize
      ].filter(Boolean).join(', ');
      announce(product.name + ' added to cart (' + summaryBits + ')');
      const badge = document.getElementById('cartCount');
      badge.classList.add('bump');
      setTimeout(() => badge.classList.remove('bump'), 300);
      toggleCart(true);  // show the cart list so the user sees what was added
      return true;
    }
    // Icon-only nav buttons show a visible count badge, so the count has to be part
    // of the accessible name (WCAG 2.5.3 Label in Name: visible text in the name).
    function syncBadgeLabel(id, count, label) {
      const btn = document.getElementById(id);
      if (btn) btn.setAttribute('aria-label', label + ', ' + count + (count === 1 ? ' item' : ' items'));
    }
    function updateCartUI() {
      const c = cart.reduce((s,i) => s + i.qty, 0);
      document.querySelector('#cartFooter button').disabled = !cart.length || cartHasUnavailableItems();
      persistShopState();
      document.getElementById('cartCount').textContent = c;
      syncBadgeLabel('cartNav', c, 'Shopping cart');
      const items = document.getElementById('cartItems'), footer = document.getElementById('cartFooter');
      if (!cart.length) { items.innerHTML = '<div class="cart-empty"><span class="cart-empty-icon" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><circle cx="9" cy="21" r="1"/><circle cx="20" cy="21" r="1"/><path d="M1 1h4l2.68 13.39a2 2 0 0 0 2 1.61h9.72a2 2 0 0 0 2-1.61L23 6H6"/></svg></span><p>Your cart is empty.</p></div>'; footer.style.display = 'none'; return; }
      footer.style.display = 'flex';
      let sub = 0;
      items.innerHTML = cart.map((item,i) => {
        const unavailable = cartItemUnavailable(item);
        const t = item.price * item.qty; sub += t;
        const meta = formatItemOptionMeta(item, { includeFit: true });
        return `<div class="cart-item"><div class="cart-item-image"><img src="${esc(item.images[0])}" alt="${esc(item.name)}" width="55" height="55"${srcsetAttr(item.images[0])} sizes="55px" loading="lazy" decoding="async" /></div><div class="cart-item-info"><h3>${esc(item.name)}</h3><div class="cart-item-meta">${meta}${unavailable ? ' · Sold Out — unavailable' : ''}</div><div class="cart-item-price">Rs. ${t}</div></div><div class="wishlist-item-actions-end"><div class="cart-item-qty"><button data-action="cart-qty" data-index="${i}" data-delta="-1"${unavailable ? ' disabled' : ''}>−</button><span>${item.qty}</span><button data-action="cart-qty" data-index="${i}" data-delta="1"${unavailable ? ' disabled' : ''}>+</button></div><button class="cart-item-remove" data-action="cart-remove" data-index="${i}">Remove</button></div></div>`;
      }).join('');
      document.getElementById('cartSubtotal').textContent = 'Rs. ' + fmt(sub);
    }
    function removeFromCart(i) { var n = cart[i] ? cart[i].name : 'Item'; cart.splice(i,1); updateCartUI(); announce('Removed ' + n + ' from cart.'); }
    function changeCartQty(i,d) {
      if (!cart[i] || cartItemUnavailable(cart[i])) { showToast('This item is unavailable. Remove it from your cart.'); return; }
      if (cart[i].qty + d <= 0) { removeFromCart(i); return; }
      const p = allProducts.find(x => x.id === cart[i].id) || cart[i];
      const cap = maxQtyFor(p, cart[i].size, cart[i].color_id || null);
      const poolOthers = cartPoolUsedQty(p, cart[i], i);
      if (poolOthers + cart[i].qty + d > cap) { showToast('Not enough stock available.'); return; }
      cart[i].qty += d; updateCartUI(); announce(cart[i].name + ' quantity ' + cart[i].qty + '.');
    }
    function toggleCart(force) {
      const o = document.getElementById('cartOverlay'), d = document.getElementById('cartDrawer');
      const open = typeof force === 'boolean' ? force : !d.classList.contains('open');
      if (open === d.classList.contains('open')) return;
      // Only one drawer at a time: opening the cart closes the favourites list.
      if (open && document.getElementById('wishlistDrawer').classList.contains('open')) toggleWishlistFilter(false);
      o.classList.toggle('open', open); d.classList.toggle('open', open);
      document.body.style.overflow = open ? 'hidden' : '';
      if (open) {
        d._previousFocus = document.activeElement;
        d.setAttribute('role', 'dialog');
        d.setAttribute('aria-modal', 'true');
        d.setAttribute('aria-label', 'Shopping cart');
        const closeBtn = d.querySelector('button[data-action="toggle-cart"]');
        if (closeBtn) setTimeout(() => closeBtn.focus(), 100);
      } else if (d._previousFocus && d._previousFocus.focus) {
        d._previousFocus.focus();
      }
    }

    // Mobile menu
    const hamburger = document.getElementById('hamburger');
    const navLinks = document.getElementById('navLinks');
    let menuPreviousBodyOverflow = '';
    hamburger.setAttribute('aria-expanded', 'false');
    hamburger.setAttribute('aria-controls', 'navLinks');
    hamburger.setAttribute('aria-label', 'Open menu');
    function setMenuOpen(open) {
      const wasOpen = navLinks.classList.contains('open');
      if (open && !wasOpen) {
        menuPreviousBodyOverflow = document.body.style.overflow;
        document.body.style.overflow = 'hidden';
      } else if (!open && wasOpen) {
        document.body.style.overflow = menuPreviousBodyOverflow;
        menuPreviousBodyOverflow = '';
      }
      navLinks.classList.toggle('open', open);
      hamburger.classList.toggle('active', open);
      hamburger.setAttribute('aria-expanded', String(open));
      hamburger.setAttribute('aria-label', open ? 'Close menu' : 'Open menu');
    }
    hamburger.addEventListener('click', () => setMenuOpen(!navLinks.classList.contains('open')));
    // FE-H2: the old navLinks click listener lived here. It fired during the
    // bubble phase — before the document-level route handler — which inverted
    // the original navigate-then-close order (navigateTo clears body overflow
    // via closeFilterDrawer, so closing first lost the menu's saved value).
    // Every menu link now carries data-close-menu and the delegated handler
    // closes after navigating, exactly like the old inline wiring.
    document.addEventListener('pointerdown', event => {
      if (!navLinks.classList.contains('open')) return;
      if (navLinks.contains(event.target) || hamburger.contains(event.target)) return;
      closeMenu();
    });
    function closeMenu() { setMenuOpen(false); }
    // Escape path for the trapped menu: closing returns focus to the trigger.
    function closeMenuAndRefocus() { closeMenu(); if (hamburger && hamburger.focus) hamburger.focus(); }

    // ================================================================
    // PARALLAX WATERMARK
    // ================================================================

    // Init
    // Load products from API (overrides hardcoded defaults when server is running)
    let lastProductsFetchAt = 0;
    let productsFetchInFlight = false;
    // F7: {original url: {400,800,1200}} rebuilt on every catalog load.
    let imageVariantsByUrl = {};
    // srcset candidates for a product image URL, or null when the image
    // predates variant generation (they all still render via src).
    function srcsetFor(url) {
      const v = url && imageVariantsByUrl[url];
      if (!v) return null;
      return Object.keys(v).sort((a, b) => Number(a) - Number(b)).map(w => v[w] + ' ' + w + 'w').join(', ');
    }
    function srcsetAttr(url) {
      const s = srcsetFor(url);
      return s ? ' srcset="' + esc(s) + '"' : '';
    }

    // Shared mapper: API product objects → storefront product view models.
    // The old bundled demo art is gone — images come from the database, with
    // a generated placeholder when a product has none.
    function mapApiProducts(data) {
      return data.map(p => {
        const imgs = [p.front_image, p.back_image, ...(p.extra_images || [])].filter(Boolean);
        const baseImages = imgs.length ? imgs : [placeholderImg(p.name)];
        const effective = p.sale_price && p.sale_price < p.price ? p.sale_price : p.price;
        const customSizeEnabled = Boolean(p.custom_size_enabled);
        const customSizeStock = p.custom_size_stock_qty != null ? p.custom_size_stock_qty : null;
        const customAvail = customSizeEnabled && (customSizeStock == null || Number(customSizeStock) > 0);
        return {
          id: p.id,
          name: p.name,
          price: effective,
          original_price: p.price,
          fit: p.fit || 'Regular',
          collection: p.category,
          drop: p.drop || '',
          rating: (p.avg_rating != null && p.review_count > 0) ? p.avg_rating : null, // real, from approved reviews only
          variants: null,
          desc: p.description || '',
          fabric_care: p.fabric_care || null,
          fit_guide: p.fit_guide || null,
          sizes: p.sizes || ['S','M','L','XL','XXL'],
          images: baseImages,
          base_images: baseImages,
          colors: Array.isArray(p.colors) ? p.colors : [],
          colors_enabled: Boolean(p.colors_enabled) && Array.isArray(p.colors) && p.colors.length > 0,
          colors_required: Boolean(p.colors_required),
          color_stock_enabled: Boolean(p.color_stock_enabled),
          color_size_stock: p.color_size_stock || null,
          designs: Array.isArray(p.designs) ? p.designs : [],
          designs_enabled: Boolean(p.designs_enabled) && Array.isArray(p.designs) && p.designs.length > 0,
          designs_required: Boolean(p.designs_required),
          custom_size_enabled: customSizeEnabled,
          custom_size_stock_qty: customSizeStock,
          custom_size_fields: Array.isArray(p.custom_size_fields) ? p.custom_size_fields : [],
          in_stock: p.in_stock !== false && (p.stock_qty == null || Number(p.stock_qty) > 0 || customAvail),
          on_sale: !!(p.sale_price && p.sale_price < p.price),
          sale_price: p.sale_price && p.sale_price < p.price ? p.sale_price : null,
          created_at: p.created_at || null,
          order_count: p.order_count || 0,
          stock_qty: p.stock_qty,
          size_stock: p.size_stock || null,
          sold_count: p.sold_count || 0,
          avg_rating: (p.avg_rating != null && p.review_count > 0) ? p.avg_rating : null,
          review_count: p.review_count || 0
        };
      });
    }

    function mergeVariantMap(into, data) {
      for (const p of data) { if (p && p.image_variants && typeof p.image_variants === 'object') Object.assign(into, p.image_variants); }
      return into;
    }

    // The HTML shell inlines page 1 of the catalog in an inert
    // <script type="application/json" id="kageCatalogSeed"> block. Reading it
    // here paints the grid instantly; the network revalidation in
    // loadProductsFromAPI() still runs (ETag usually answers 304) and owns
    // productsLoadedFromApi, so nothing renders from stale data for long.
    function readCatalogSeed() {
      try {
        const el = document.getElementById('kageCatalogSeed');
        if (!el) return null;
        const data = JSON.parse(el.textContent);
        if (data && Array.isArray(data.products)) return data;
        return null;
      } catch (e) { return null; }
    }

    function refreshCatalogViews() {
      renderCollectionGrid();
      initHomePageSections();
      syncCollectionVisibility();
      syncCategoryCardPhotos();
      updateCartUI();
      renderWishlistDrawer();
    }

    // Applies one envelope page from /api/products?page=N. Page 1 replaces,
    // later pages merge by id. Returns true when the catalog is complete.
    function applyCatalogEnvelope(env, replace) {
      const list = mapApiProducts(env.products || []);
      if (replace) {
        allProducts = list;
        imageVariantsByUrl = mergeVariantMap({}, env.products || []);
      } else {
        const seen = new Set(allProducts.map(p => p.id));
        for (const p of list) if (!seen.has(p.id)) allProducts.push(p);
        imageVariantsByUrl = mergeVariantMap(imageVariantsByUrl, env.products || []);
      }
      catalogTotal = Number(env.total) || allProducts.length;
      catalogNextPage = (Number(env.page) || 1) + 1;
      catalogExhausted = env.hasMore === false || list.length === 0 || allProducts.length >= catalogTotal;
      return catalogExhausted;
    }

    // Fetches remaining server pages sequentially and appends them. Memoized:
    // concurrent callers share one walk. Tolerates an array response (an older
    // server, or a test double answering /api/products wholesale) as meaning
    // "the full catalog".
    function loadRemainingCatalogPages() {
      if (catalogLoadPromise) return catalogLoadPromise;
      catalogLoadPromise = (async () => {
        try {
          while (!catalogExhausted) {
            const page = catalogNextPage;
            const res = await fetch('/api/products?page=' + page);
            if (!res.ok) break;
            const data = await res.json();
            if (Array.isArray(data)) {
              allProducts = mapApiProducts(data);
              imageVariantsByUrl = mergeVariantMap({}, data);
              catalogTotal = allProducts.length;
              catalogExhausted = true;
              break;
            }
            applyCatalogEnvelope(data, false);
            refreshCatalogViews();
          }
        } catch (e) {
          console.error('Background catalog load stopped:', e);
        } finally {
          catalogLoadPromise = null;
        }
      })();
      return catalogLoadPromise;
    }

    // Searching, filtering or sorting a partially loaded catalog would miss
    // products, so those paths finish the load first. Synchronous when the
    // catalog is already complete (the common case after boot).
    function withFullCatalog(render) {
      if (catalogExhausted) { render(); return; }
      // Still fetching the rest of the catalog: keep any painted cards on
      // screen (marked busy) and skeleton only an empty grid, so a search
      // or filter never flashes a blank page.
      const grid = document.getElementById('collectionGrid');
      if (grid) {
        if (!grid.querySelector('.product-card')) grid.innerHTML = skeletonProductCards(GRID_PAGE);
        grid.setAttribute('aria-busy', 'true');
      }
      loadRemainingCatalogPages().then(() => { clearGridBusy(grid); render(); });
    }

    // Paints from the inlined seed (no network), then finishes the catalog in
    // the background. Returns true when a seed was applied.
    function paintCatalogSeed() {
      const seed = readCatalogSeed();
      if (!seed) return false;
      applyCatalogEnvelope(seed, true);
      refreshCatalogViews();
      loadRemainingCatalogPages();
      return true;
    }

    async function loadProductsFromAPI() {
      if (productsFetchInFlight) return;
      productsFetchInFlight = true;
      lastProductsFetchAt = Date.now();
      // First load (or a retry after an outage) with nothing painted yet:
      // skeleton cards hold the grid's shape until the catalog lands. A
      // seed-painted or already-loaded grid keeps its cards — no flash.
      if (!allProducts.length) {
        showGridSkeleton(document.getElementById('bestSellersGrid'), 8);
        showGridSkeleton(document.getElementById('collectionGrid'), GRID_PAGE);
      }
      try {
        // Default HTTP cache mode: revalidate via Cache-Control/ETag, never
        // persist the catalog in localStorage/sessionStorage across visits.
        const res = await (consumeEarlyFetch('/api/products') || fetch('/api/products'));
        if (!res.ok) throw new Error('Catalog request failed');
        const data = await res.json();
        if (!Array.isArray(data)) throw new Error('Invalid catalog');
        allProducts = mapApiProducts(data);
        imageVariantsByUrl = mergeVariantMap({}, data);
        catalogTotal = allProducts.length;
        catalogExhausted = true;
        productsLoadedFromApi = true;
        document.getElementById('productLoadError').hidden = true;
        restoreShopState();
        if (currentProduct && document.getElementById('page-product').classList.contains('active')) {
          const fresh = allProducts.find(p => p.id === currentProduct.id);
          if (fresh) {
            currentProduct = fresh;
            if (fresh.colors_enabled) {
              const validColor = (fresh.colors || []).some(c => c.id === detailColorId);
              if (!validColor) detailColorId = defaultColorFor(fresh);
            } else {
              detailColorId = null;
            }
            if (fresh.designs_enabled) {
              const validDesign = (fresh.designs || []).some(d => d.id === detailDesignId);
              if (!validDesign) detailDesignId = defaultDesignFor(fresh);
            } else {
              detailDesignId = null;
            }
            if (!sizeAvailable(fresh, detailSize, detailColorId)) detailSize = defaultSizeFor(fresh, detailColorId);
            detailQty = Math.max(1, Math.min(detailQty, Math.max(1, maxQtyFor(fresh, detailSize, detailColorId))));
            document.getElementById('detailQty').textContent = detailQty;
            renderColorPicker(fresh);
            renderDesignPicker(fresh);
            renderSizePicker(fresh);
            renderDetailGallery(fresh, resolveGalleryImages(fresh, detailColorId, detailDesignId));
            renderDetailAvailability(fresh);
            renderUrgency(fresh);
          }
        }
        if (document.getElementById('page-checkout').classList.contains('active')) renderCheckout();
        renderCollectionGrid();
        initHomePageSections();
        syncCollectionVisibility();
        syncCategoryCardPhotos();
      } catch(e) {
        console.error('Could not load catalog:', e);
        productsLoadedFromApi = false;
        // Keep a seed-painted catalog on screen rather than blanking it.
        if (!allProducts.length) {
          document.getElementById('productLoadError').hidden = false;
        }
        renderCollectionGrid();
        initHomePageSections();
        syncCollectionVisibility();
      } finally {
        productsFetchInFlight = false;
      }
    }

    // ================================================================
    // CUSTOMER ACCOUNTS
    // ================================================================
    let currentCustomer = null;

    // PERF: the session cookie is httpOnly, so this readable companion cookie
    // (set only when a customer session exists, cleared on logout) is the only
    // signal the page can see. Without it we skip the /api/customers/me probe
    // entirely — a first-time visitor should not pay for a round trip that can
    // only answer "nobody". Unknown/blocked cookies fail open (probe as before).
    function hasCustomerSessionHint() {
      try {
        const jar = String(document.cookie || '');
        return /(?:^|;\s*)kage\.signed_in=1(?:;|$)/.test(jar);
      } catch (e) { return true; }
    }

    async function checkCustomerAuth(force) {
      if (!force && !hasCustomerSessionHint()) {
        currentCustomer = null;
        updateAccountUI();
        return;
      }
      try {
        const res = await fetch('/api/customers/me');
        if (res.ok) {
          const data = await res.json();
          currentCustomer = data.customer || null;
          updateAccountUI();
          if (currentCustomer) updateVerifyBanner(currentCustomer.email_verified !== false);
        } else {
          currentCustomer = null;
          updateAccountUI();
        }
      } catch (e) {
        currentCustomer = null;
        updateAccountUI();
      }
    }

    function updateAccountUI() {
      const btn = document.getElementById('customerAccountBtn');
      if (!btn) return;
      if (currentCustomer) {
        btn.style.opacity = '1';
        btn.style.cursor = 'pointer';
        btn.title = currentCustomer.name || currentCustomer.email;
        btn.innerHTML = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/></svg>';
              } else {
                btn.style.opacity = '0.6';
                btn.style.cursor = 'pointer';
                btn.title = 'Sign in';
                btn.innerHTML = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/></svg>';
              }
    }

    // If the hint cookie is missing but a session somehow exists (cleared
    // cookie jar, an older tab), one forced probe before showing the sign-in
    // form keeps a signed-in shopper signed in. Costs nothing for anonymous
    // visitors until they click, and never runs on page load.
    async function handleAccountClick() {
      if (!currentCustomer && !hasCustomerSessionHint()) await checkCustomerAuth(true);
      if (currentCustomer) {
        navigateTo('account');
        loadAccountPage();
      } else {
        openCustModal();
      }
    }

    function openCustModal() {
      document.getElementById('custOverlay')._previousFocus = document.activeElement;
      document.getElementById('custOverlay').classList.add('open');
      showCustLogin();
      setTimeout(() => document.getElementById('custLoginEmail').focus(), 80);
    }
    function closeCustModal() {
      document.getElementById('custOverlay').classList.remove('open');
      document.getElementById('custLoginError').style.display = 'none';
      document.getElementById('custSignupError').style.display = 'none';
      document.getElementById('custOverlay')._previousFocus?.focus();
    }
    // Three views share the modal: sign in, create account, forgot password.
    // They are <form>s, so Enter submits whichever one is showing.
    function setCustView(view) {
      for (const id of ['custLoginView', 'custSignupView', 'custResetView']) {
        const el = document.getElementById(id);
        if (el) el.classList.toggle('is-hidden', id !== view);
      }
    }
    function showCustLogin() {
      setCustView('custLoginView');
      document.getElementById('custLoginError').style.display = 'none';
    }
    function showCustSignup() {
      setCustView('custSignupView');
      document.getElementById('custSignupError').style.display = 'none';
    }
    function showCustReset() {
      setCustView('custResetView');
      const err = document.getElementById('custResetError');
      const msg = document.getElementById('custResetMsg');
      if (err) err.style.display = 'none';
      if (msg) { msg.hidden = true; msg.textContent = ''; }
      // Carry whatever was typed in the sign-in form over to the reset form.
      const loginEmail = document.getElementById('custLoginEmail');
      const resetEmail = document.getElementById('custResetEmail');
      if (resetEmail && loginEmail && loginEmail.value.trim()) resetEmail.value = loginEmail.value.trim();
      setTimeout(() => resetEmail && resetEmail.focus(), 60);
    }

    // Forgot password — the modal has its own form now (no browser dialog).
    async function submitCustResetRequest(e) {
      if (e && e.preventDefault) e.preventDefault();
      const input = document.getElementById('custResetEmail');
      const err = document.getElementById('custResetError');
      const msg = document.getElementById('custResetMsg');
      const btn = document.getElementById('custResetBtn');
      const email = (input.value || '').trim();
      err.style.display = 'none';
      msg.hidden = true;
      if (!email) {
        err.textContent = 'Enter the email address on your account.';
        err.style.display = 'block';
        input.focus();
        return;
      }
      setButtonLoading(btn, true, 'Sending…');
      try {
        const res = await fetch('/api/auth/forgot-password', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email, user_type: 'customer' })
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          err.textContent = data.error || 'We could not send the reset email. Please try again.';
          err.style.display = 'block';
          return;
        }
        // Deliberately vague about whether the account exists (no enumeration),
        // but explicit about where to look — spam included.
        msg.innerHTML = '<strong>Reset link sent.</strong>If an account exists for ' + esc(email) +
          ', the email is on its way. It can take a minute — check your inbox and the spam folder.';
        msg.hidden = false;
      } catch (err2) {
        err.textContent = 'Connection error. Please try again.';
        err.style.display = 'block';
      } finally {
        setButtonLoading(btn, false);
      }
    }

    // ---------- Password reset (email link lands on /reset-password?token=...&type=...) ----------
    let resetToken = '';
    let resetUserType = 'customer';

    function initPasswordReset() {
      try {
        const params = new URLSearchParams(window.location.search);
        resetToken = params.get('token') || '';
        resetUserType = params.get('type') === 'admin' ? 'admin' : 'customer';
        const rstPw = document.getElementById('rstPassword');
        if (rstPw) rstPw.placeholder = 'New password (min. ' + (resetUserType === 'admin' ? 14 : 10) + ' characters)';
      } catch (e) { resetToken = ''; }
      const err = document.getElementById('rstError');
      if (!resetToken && err) {
        err.textContent = 'This reset link is missing its token. Request a new reset email and use the link inside it.';
        err.style.display = 'block';
      }
    }

    async function submitPasswordReset(e) {
      e.preventDefault();
      const err = document.getElementById('rstError');
      const msg = document.getElementById('rstMsg');
      err.style.display = 'none'; msg.style.display = 'none';
      const password = document.getElementById('rstPassword').value;
      const confirm = document.getElementById('rstConfirm').value;
      if (!resetToken) { err.textContent = 'Reset token missing — use the link from your reset email.'; err.style.display = 'block'; return; }
      const resetMin = resetUserType === 'admin' ? 14 : 10;
      if (!password || password.length < resetMin) { err.textContent = 'Password must be at least ' + resetMin + ' characters.'; err.style.display = 'block'; return; }
      if (password !== confirm) { err.textContent = 'Passwords do not match.'; err.style.display = 'block'; return; }
      const btn = e.target.querySelector('button[type=submit]');
      setButtonLoading(btn, true, 'Updating…');
      try {
        const res = await fetch('/api/auth/reset-password', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ token: resetToken, password, user_type: resetUserType })
        });
        const data = await res.json().catch(() => ({}));
        if (res.ok) {
          msg.textContent = data.message || 'Password reset. Sign in with your new password.';
          msg.style.display = 'block';
          document.getElementById('rstPassword').value = '';
          document.getElementById('rstConfirm').value = '';
          resetToken = '';
        } else {
          err.textContent = data.error || 'Reset failed. The link may have expired — request a new one.';
          err.style.display = 'block';
        }
      } catch (e2) {
        err.textContent = 'Connection error. Please try again.';
        err.style.display = 'block';
      } finally {
        setButtonLoading(btn, false);
      }
    }

    // ---------- Email verification (link lands on /verify-email?token=...) ----------
    let verifyToken = '';

    function initEmailVerification() {
      const err = document.getElementById('vfyError');
      const msg = document.getElementById('vfyMsg');
      if (err) { err.textContent = ''; err.style.display = 'none'; }
      if (msg) { msg.style.display = 'none'; }
      try { verifyToken = new URLSearchParams(window.location.search).get('token') || ''; } catch (e) { verifyToken = ''; }
      if (!verifyToken) {
        if (err) { err.textContent = 'This verification link is missing its token. Open the link from your verification email, or resend it from your account page.'; err.style.display = 'block'; }
        return;
      }
      verifyEmail();
    }

    async function verifyEmail() {
      const err = document.getElementById('vfyError');
      const msg = document.getElementById('vfyMsg');
      // Inline spinner while the verification request is in flight.
      if (msg) { msg.innerHTML = SPINNER_HTML + ' Verifying your email…'; msg.style.display = 'block'; }
      try {
        const res = await fetch('/api/auth/verify-email?token=' + encodeURIComponent(verifyToken));
        const data = await res.json().catch(() => ({}));
        if (res.ok) {
          verifyToken = '';
          await checkCustomerAuth();
          if (msg) { msg.textContent = data.message || 'Email verified! Your order history is now available.'; msg.style.display = 'block'; }
        } else if (err) {
          err.textContent = data.error || 'Verification failed. The link may have expired — resend it from your account page.';
          err.style.display = 'block';
        }
      } catch (e) {
        if (err) { err.textContent = 'Connection error. Please try again.'; err.style.display = 'block'; }
      }
    }

    async function resendVerificationEmail(btn) {
      setButtonLoading(btn, true, 'Sending…');
      try {
        const res = await fetch('/api/customers/resend-verification', { method: 'POST' });
        const data = await res.json().catch(() => ({}));
        showToast(res.ok ? (data.message || 'Verification email sent. Check your inbox — and the spam folder, just in case.') : (data.error || 'Could not send the verification email.'));
      } catch (e) { showToast('Connection error. Please try again.'); }
      setButtonLoading(btn, false);
    }

    // Show/hide the "verify your email" banner on the account page.
    function updateVerifyBanner(verified) {
      const banner = document.getElementById('acctVerifyBanner');
      if (!banner) return;
      banner.hidden = !!verified;
    }

    async function submitCustLogin() {
      const email = document.getElementById('custLoginEmail').value.trim();
      const password = document.getElementById('custLoginPassword').value;
      const errEl = document.getElementById('custLoginError');
      const btn = document.getElementById('custLoginBtn');
      if (!email || !password) { errEl.textContent = 'Please fill in all fields.'; errEl.style.display = 'block'; return; }
      setButtonLoading(btn, true, 'Signing in…');
      try {
        const res = await fetch('/api/customers/login', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email, password })
        });
        const data = await res.json();
        if (!res.ok) { errEl.textContent = data.error || 'Login failed.'; errEl.style.display = 'block'; return; }
        currentCustomer = data.customer;
        updateAccountUI();
        closeCustModal();
        if (location.pathname === '/account') { navigateTo('account', null, { skipHistory: true }); loadAccountPage(); }
        showToast('Welcome back, ' + (currentCustomer.name || 'Clan Member') + '!');
      } catch (e) {
        errEl.textContent = 'Something went wrong. Please try again.'; errEl.style.display = 'block';
      } finally {
        setButtonLoading(btn, false);
      }
    }

    async function submitCustSignup() {
      const name = document.getElementById('custSignupName').value.trim();
      const email = document.getElementById('custSignupEmail').value.trim();
      const password = document.getElementById('custSignupPassword').value;
      const errEl = document.getElementById('custSignupError');
      const btn = document.getElementById('custSignupBtn');
      if (!email || !password) { errEl.textContent = 'Email and password are required.'; errEl.style.display = 'block'; return; }
      if (password.length < 10) { errEl.textContent = 'Password must be at least 10 characters.'; errEl.style.display = 'block'; return; }
      setButtonLoading(btn, true, 'Creating…');
      try {
        const res = await fetch('/api/customers/signup', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email, password, name })
        });
        const data = await res.json();
        if (!res.ok) { errEl.textContent = data.error || 'Signup failed.'; errEl.style.display = 'block'; return; }
        currentCustomer = data.customer;
        updateAccountUI();
        closeCustModal();
        if (location.pathname === '/account') { navigateTo('account', null, { skipHistory: true }); loadAccountPage(); }
        showToast('Account created! Check your inbox and spam folder for the verification link.');
      } catch (e) {
        errEl.textContent = 'Something went wrong. Please try again.'; errEl.style.display = 'block';
      } finally {
        setButtonLoading(btn, false);
      }
    }

    async function customerLogout(btn) {
      setButtonLoading(btn, true, 'Signing out…');
      try { await fetch('/api/customers/logout', { method: 'POST' }); } catch (e) {}
      currentCustomer = null;
      updateAccountUI();
      navigateTo('home');
      showToast('Signed out.');
      setButtonLoading(btn, false);
    }

    async function loadAccountPage() {
      if (!currentCustomer) { openCustModal(); return; }
      document.getElementById('acctName').textContent = currentCustomer.name || 'Clan Member';
      document.getElementById('acctEmail').textContent = currentCustomer.email;
      document.getElementById('acctNameInput').value = currentCustomer.name || '';
      document.getElementById('acctPhone').value = currentCustomer.phone || '';
      document.getElementById('acctAddress').value = currentCustomer.address || '';
      document.getElementById('acctCity').value = currentCustomer.city || '';
      updateVerifyBanner(currentCustomer.email_verified !== false);
      // Load orders — skeleton rows while the history fetch is in flight.
      const ordersEl = document.getElementById('acctOrders');
      accountOrders = [];
      ordersEl.innerHTML = skeletonOrderRows(3);
      ordersEl.setAttribute('aria-busy', 'true');
      try {
        const res = await fetch('/api/customers/orders');
        if (!res.ok) throw new Error('Order history unavailable');
        const data = await res.json();
        const verified = data.email_verified !== false;
        updateVerifyBanner(verified);
        renderAccountOrders(data.orders, verified);
      } catch (e) {
        document.getElementById('acctOrders').textContent = 'Could not load your orders. Please try again later.';
      } finally {
        ordersEl.removeAttribute('aria-busy');
      }
    }

    // ---- Order history -------------------------------------------------
    // Every order the account owns (by customer_id or by its own email), each
    // one expandable into full details: items with sizes and line totals,
    // subtotal/delivery/total, payment state and the delivery address.
    let accountOrders = [];
    const ORDER_STATUS_LABELS = {
      pending: 'Pending',
      awaiting_verification: 'Awaiting payment',
      confirmed: 'Confirmed',
      shipped: 'Shipped',
      delivered: 'Delivered',
      cancelled: 'Cancelled'
    };
    const ORDER_STATUS_NOTES = {
      pending: 'We have your order and will start packing it shortly.',
      awaiting_verification: 'We are checking your payment.',
      confirmed: 'Confirmed and being prepared for dispatch.',
      shipped: 'On its way — our courier will call before delivery.',
      delivered: 'Delivered. Thanks for shopping with KAGE Culture.',
      cancelled: 'This order was cancelled.'
    };

    function orderStatusLabel(status) {
      return ORDER_STATUS_LABELS[String(status || '').toLowerCase()] || String(status || 'Pending');
    }

    function orderMoney(value) {
      const n = Number(value);
      if (!Number.isFinite(n)) return 'Rs. ' + esc(value);
      return 'Rs. ' + n.toLocaleString('en-US', { maximumFractionDigits: 0 });
    }

    // Products are captured in the order's items_json; when the catalog already
    // knows the product we link straight to it, otherwise the row stays plain.
    function orderItemProductId(item) {
      if (item && item.id != null) {
        const match = allProducts.find(p => String(p.id) === String(item.id));
        if (match) return match.id;
      }
      return null;
    }

    function renderOrderItems(order) {
      const items = Array.isArray(order.items) ? order.items : [];
      if (!items.length) return '<p class="order-detail-note">This order has no item details on file.</p>';
      return '<ul class="order-items">' + items.map(item => {
        const pid = orderItemProductId(item);
        const name = esc(item.name || 'Item');
        const thumb = item.image
          ? `<img class="order-item-thumb" src="${esc(item.image)}" alt="" width="48" height="48" loading="lazy" decoding="async" />`
          : '<span class="order-item-thumb order-item-thumb-empty" aria-hidden="true"></span>';
        const label = pid != null
          ? `<button type="button" class="order-item-name order-item-link" data-action="order-open-product" data-pid="${Number(pid)}">${name}</button>`
          : `<span class="order-item-name">${name}</span>`;
        const unit = item.unit != null ? `<span class="order-item-unit">${orderMoney(item.unit)} each</span>` : '';
        const meta = formatItemOptionMeta(item, { qty: item.qty != null ? item.qty : 1 });
        return `<li class="order-item">
          ${thumb}
          <span class="order-item-main">
            ${label}
            <span class="order-item-meta">${meta || ('Size ' + esc(item.size || '—') + ' · Qty ' + esc(item.qty != null ? item.qty : 1))}</span>
            ${unit}
          </span>
          <span class="order-item-total">${orderMoney(item.total)}</span>
        </li>`;
      }).join('') + '</ul>';
    }

    function renderOrderDetailBody(order) {
      const status = String(order.status || 'pending').toLowerCase();
      const note = ORDER_STATUS_NOTES[status];
      const placed = order.created_at ? new Date(order.created_at).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '';
      const payLabel = order.payment_method === 'bank' ? 'Bank transfer'
        : order.payment_method === 'jazzcash' ? 'JazzCash'
        : order.payment_method === 'cod' || !order.payment_method ? 'Cash on delivery'
        : order.payment_method;
      const shippingLabel = order.shipping_pending
        ? 'Confirmed by phone (Rs. 250 – Rs. 500)'
        : orderMoney(order.shipping);
      const address = (order.address || order.city || order.phone)
        ? `<address class="order-address">${esc(order.address || '')}${order.address && order.city ? '<br />' : ''}${esc(order.city || '')}${order.phone ? `<br />${esc(order.phone)}` : ''}</address>`
        : '<p class="order-detail-note">No delivery address on file.</p>';
      const paymentState = [
        order.payment_verified ? 'Payment verified' : null,
        order.cod_confirmed ? 'Cash on delivery confirmed' : null,
        order.payment_ref ? `Reference: ${esc(order.payment_ref)}` : null
      ].filter(Boolean).join(' · ');
      return `
        <div class="order-detail-head">
          <span class="order-status order-status-${esc(status)}">${esc(orderStatusLabel(status))}</span>
          ${placed ? `<span class="order-detail-date">Placed ${esc(placed)}</span>` : ''}
        </div>
        ${note ? `<p class="order-detail-status-note">${esc(note)}</p>` : ''}
        <h3 class="order-detail-h">Items</h3>
        ${renderOrderItems(order)}
        <h3 class="order-detail-h">Summary</h3>
        <dl class="order-totals">
          <div><dt>Subtotal</dt><dd>${orderMoney(order.subtotal)}</dd></div>
          <div><dt>Delivery</dt><dd>${shippingLabel}</dd></div>
          <div class="order-totals-grand"><dt>${order.shipping_pending ? 'Total (before delivery)' : 'Total'}</dt><dd>${orderMoney(order.total)}</dd></div>
        </dl>
        <h3 class="order-detail-h">Payment</h3>
        <p class="order-detail-line">${esc(payLabel)}${paymentState ? ` · ${paymentState}` : ''}</p>
        <h3 class="order-detail-h">Delivery</h3>
        ${address}
        ${order.notes ? `<h3 class="order-detail-h">Notes</h3><p class="order-detail-line">${esc(order.notes)}</p>` : ''}
        <p class="order-detail-actions">
          <a class="order-detail-track" href="/tracking" data-route="tracking" data-action="order-track">Track this order</a>
        </p>`;
    }

    // The list itself: one row per order, expandable in place (works without
    // any dialog, and keeps every order visible at once).
    function renderAccountOrders(orders, verified) {
      const wrap = document.getElementById('acctOrders');
      accountOrders = Array.isArray(orders) ? orders : [];
      if (!accountOrders.length) {
        // The server ships an empty list while the email is unverified, so the
        // empty state has to explain *why* and offer the way out.
        wrap.innerHTML = verified === false
          ? '<div class="text-muted-block">Verify your email to see your orders. <a href="#" data-action="resend-verification" class="link-accent-underline">Resend verification email</a></div>'
          : '<div class="text-muted-block">No orders yet. Time to shop!</div>';
        return;
      }
      const summary = `${accountOrders.length} order${accountOrders.length === 1 ? '' : 's'}`;
      wrap.innerHTML = `<p class="order-history-count">${summary}</p>`
        + accountOrders.map((o, index) => {
          const status = String(o.status || 'pending').toLowerCase();
          const date = o.created_at ? new Date(o.created_at).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : '';
          const itemCount = Array.isArray(o.items) ? o.items.reduce((sum, it) => sum + (Number(it.qty) || 1), 0) : 0;
          const id = `order-detail-${index}`;
          const meta = [date, itemCount ? `${itemCount} item${itemCount === 1 ? '' : 's'}` : null].filter(Boolean).join(' · ');
          return `<div class="order-card" data-order-index="${index}">
            <button type="button" class="order-row" data-action="order-toggle" data-index="${index}" aria-expanded="false" aria-controls="${id}">
              <span class="order-row-main">
                <span class="order-num">${esc(o.order_number)}</span>
                <span class="order-status order-status-${esc(status)}">${esc(orderStatusLabel(status))}</span>
                <span class="order-date">${esc(meta)}</span>
              </span>
              <span class="order-row-aside">
                <span class="order-total">${orderMoney(o.total)}</span>
                <span class="order-chevron" aria-hidden="true"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m6 9 6 6 6-6"/></svg></span>
              </span>
              <span class="sr-only">Show order details</span>
            </button>
            <div class="order-detail" id="${id}" hidden>${renderOrderDetailBody(o)}</div>
          </div>`;
        }).join('');
    }

    function toggleOrderDetail(button) {
      const index = Number(button.dataset.index);
      const detail = document.getElementById('order-detail-' + index);
      if (!detail) return;
      const open = button.getAttribute('aria-expanded') !== 'true';
      button.setAttribute('aria-expanded', String(open));
      detail.hidden = !open;
      button.classList.toggle('is-open', open);
      const card = button.closest('.order-card');
      if (card) card.classList.toggle('is-open', open);
    }

    async function saveAccountProfile(btn) {
      const msg = document.getElementById('acctProfileMsg');
      const body = {
        name: document.getElementById('acctNameInput').value.trim(),
        phone: document.getElementById('acctPhone').value.trim(),
        address: document.getElementById('acctAddress').value.trim(),
        city: document.getElementById('acctCity').value.trim()
      };
      setButtonLoading(btn, true, 'Saving…');
      try {
        const res = await fetch('/api/customers/me', {
          method: 'PUT', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body)
        });
        const data = await res.json();
        if (res.ok) {
          currentCustomer = data.customer;
          document.getElementById('acctName').textContent = currentCustomer.name || 'Clan Member';
          msg.textContent = 'Profile saved!'; msg.className = 'acct-msg success';
        } else {
          msg.textContent = data.error || 'Failed to save.'; msg.className = 'acct-msg error';
        }
      } catch (e) {
        msg.textContent = 'Something went wrong.'; msg.className = 'acct-msg error';
      } finally {
        setButtonLoading(btn, false);
      }
      setTimeout(() => { msg.textContent = ''; }, 3000);
    }

    async function changeAccountPassword(btn) {
      const msg = document.getElementById('acctPwMsg');
      const currentPassword = document.getElementById('acctCurrentPw').value;
      const newPassword = document.getElementById('acctNewPw').value;
      if (!currentPassword || !newPassword) { msg.textContent = 'Both fields are required.'; msg.className = 'acct-msg error'; return; }
      if (newPassword.length < 10) { msg.textContent = 'New password must be at least 10 characters.'; msg.className = 'acct-msg error'; return; }
      setButtonLoading(btn, true, 'Updating…');
      try {
        const res = await fetch('/api/customers/me', {
          method: 'PUT', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ currentPassword, newPassword })
        });
        const data = await res.json();
        if (res.ok) {
          msg.textContent = 'Password updated!'; msg.className = 'acct-msg success';
          document.getElementById('acctCurrentPw').value = '';
          document.getElementById('acctNewPw').value = '';
        } else {
          msg.textContent = data.error || 'Failed to update.'; msg.className = 'acct-msg error';
        }
      } catch (e) {
        msg.textContent = 'Something went wrong.'; msg.className = 'acct-msg error';
      } finally {
        setButtonLoading(btn, false);
      }
      setTimeout(() => { msg.textContent = ''; }, 3000);
    }

    document.addEventListener('keydown', e => {
      const open = [
        ['#custOverlay.open .cust-card', closeCustModal],
        ['#filterDrawer.open', closeFilterDrawer],
        ['#wishlistDrawer.open', toggleWishlistFilter],
        ['#cartDrawer.open', toggleCart],
        ['#imageZoomOverlay:not([hidden])', closeImageZoom],
        ['#navLinks.open', closeMenuAndRefocus]
      ].map(([selector, close]) => ({ el: document.querySelector(selector), close })).find(x => x.el);
      if (!open) { if (e.key === 'Escape' && navLinks.classList.contains('open')) { closeMenu(); hamburger.focus(); } return; }
      if (e.key === 'Escape') { e.preventDefault(); open.close(); return; }
      if (e.key !== 'Tab') return;
      const focusables = [...open.el.querySelectorAll('a[href], button:not(:disabled), input:not(:disabled), select, textarea, [tabindex]:not([tabindex="-1"])')]
        .filter(el => el.getClientRects().length);
      if (!focusables.length) return;
      const first = focusables[0], last = focusables[focusables.length - 1];
      if (e.shiftKey && (document.activeElement === first || !open.el.contains(document.activeElement))) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && (document.activeElement === last || !open.el.contains(document.activeElement))) { e.preventDefault(); first.focus(); }
    });
    const requestedPath = location.pathname;
    if (requestedPath === '/confirmation' && !lastOrder) history.replaceState(null, '', '/');
    const initialPath = location.pathname;
    setupFilters(); updateCartUI();
    // Skeleton cards first: when the inlined seed is present it paints over
    // them in the same frame (no flash), and when it is not — slow network,
    // seed skipped — the skeletons hold the layout until the catalog lands.
    showGridSkeleton(document.getElementById('bestSellersGrid'), 8);
    showGridSkeleton(document.getElementById('collectionGrid'), GRID_PAGE);
    // Paint instantly from the inlined catalog seed (server-rendered first
    // page) if one is present — no network wait for the first paint. The
    // seed is public catalog data only; loadProductsFromAPI() revalidates it.
    paintCatalogSeed();
    if (initialPath === '/tracking') navigateTo('tracking', null, { skipHistory: true });
    else if (initialPath === '/confirmation' && lastOrder) navigateTo('confirmation', null, { skipHistory: true });
    else navigateTo('home', null, { skipHistory: true });
    // Deep-link restore runs after the catalog loads; only then is boot routing
    // done. Resolve AND reject paths flip the flag so a failed boot fetch can
    // never wedge later navigations out of focus management.
    // F1: the server renders a plain #ssrContent block (product summary or
    // collection list) into the shell for crawlers and pre-boot paint. Now
    // that the SPA has routed, drop it — otherwise users would see two copies.
    const removeSsrContent = () => {
      const el = document.getElementById('ssrContent');
      if (el && el.parentNode) el.parentNode.removeChild(el);
    };
    const finishBootRouting = () => {
      settleBootCards();
      // Drop the SSR block BEFORE routing so the first post-hydration render
      // measures the settled layout (e.g. first-image promotion needs the
      // card in view).
      removeSsrContent();
      if (location.pathname === initialPath && initialPath !== '/') restoreRouteFromLocation();
      bootNavComplete = true;
    };
    Promise.all([loadProductsFromAPI(), checkCustomerAuth()]).then(finishBootRouting, finishBootRouting);

    // Auto-refresh the grid when the tab regains focus (e.g. after an admin upload)
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden && Date.now() - lastProductsFetchAt > 15000) loadProductsFromAPI();
    });

    // ================================================================
    // LAZY IMAGE LOADING
    // ================================================================
    function initLazyImages() {
      const imgs = document.querySelectorAll('img[data-src]');
      if (!imgs.length) return;

      const imgObserver = new IntersectionObserver((entries) => {
        entries.forEach(entry => {
          if (entry.isIntersecting) {
            const img = entry.target;
            img.src = img.dataset.src;
            img.onload = () => img.classList.add('loaded');
            img.onerror = () => img.classList.add('loaded'); // show even on error
            img.removeAttribute('data-src');
            imgObserver.unobserve(img);
          }
        });
      }, { rootMargin: '200px 0px' });

      imgs.forEach(img => imgObserver.observe(img));
    }

    // ================================================================
    // HEADER SCROLL EFFECT
    // ================================================================
    const siteHeader = document.querySelector('.site-header');
    if (siteHeader) {
      let lastScrollY = 0;
      window.addEventListener('scroll', () => {
        const y = window.scrollY;
        if (y > 80) {
          siteHeader.style.boxShadow = '0 2px 12px rgba(0,0,0,0.06)';
        } else {
          siteHeader.style.boxShadow = 'none';
        }
        lastScrollY = y;
      }, { passive: true });
    }

    // Publish the fixed header's real height (it wraps onto two rows on phones).
    if (siteHeader) {
      const syncHeaderHeight = () => document.documentElement.style.setProperty('--header-h', siteHeader.offsetHeight + 'px');
      syncHeaderHeight();
      if (window.ResizeObserver) new ResizeObserver(syncHeaderHeight).observe(siteHeader);
      else window.addEventListener('resize', syncHeaderHeight);
    }

    // ================================================================
    // FE-H2: DELEGATED EVENTS — no inline handlers anywhere.
    // Clickables carry data-route="page" (with optional data-filter,
    // data-close-menu, data-init-shop, data-load-account) or
    // data-action="name" (with data-* params). A single document
    // listener routes; closest() picks the innermost match, so a
    // control nested inside another (e.g. a wishlist heart inside a
    // product card) behaves exactly like its old stopPropagation().
    // (data-nav is a different, older namespace: the active-link key.)
    // ================================================================
    function handleDelegatedNav(el) {
      const filter = el.dataset.filter === '@current'
        ? currentCollectionFilter
        : (el.dataset.filter || undefined);
      navigateTo(el.dataset.route, filter);
      if (el.hasAttribute('data-close-menu')) closeMenu();
      if (el.hasAttribute('data-init-shop')) initShop(el.dataset.initShop);
      if (el.hasAttribute('data-load-account')) loadAccountPage();
    }

    // FE-H2 action table: static controls (batch B) and JS-rendered
    // templates (batch C) share these names. Unknown names are ignored.
    const DELEGATED_ACTIONS = {
      'toggle-cart': () => toggleCart(),
      'toggle-wishlist': () => toggleWishlistFilter(),
      'open-filter': () => openFilterDrawer(),
      'close-filter': () => closeFilterDrawer(),
      'close-filter-render': () => { closeFilterDrawer(); visibleCount = GRID_PAGE; withFullCatalog(renderCollectionGrid); },
      'reset-filters': () => resetFilters(),
      'detail-add': () => detailAddToCart(),
      'detail-qty': (el) => detailChangeQty(Number(el.dataset.delta || 1)),
      'start-checkout': () => startCheckout(),
      'place-order': () => placeOrder(),
      'load-more': () => loadMore(),
      'load-products': (el) => {
        setButtonLoading(el, true, 'Loading…');
        return Promise.resolve(loadProductsFromAPI()).then(
          () => setButtonLoading(el, false),
          () => setButtonLoading(el, false)
        );
      },
      'account': () => handleAccountClick(),
      'go-track': () => goTrackOrder(),
      'resend-verification': (el) => resendVerificationEmail(el),
      'order-toggle': (el) => toggleOrderDetail(el),
      'order-open-product': (el) => openProductDetail(Number(el.dataset.pid)),
      'order-track': () => goTrackOrder(),
      'request-pw-reset': () => showCustReset(),
      'cust-show-login': () => showCustLogin(),
      'cust-show-signup': () => showCustSignup(),
      'cust-login': () => submitCustLogin(),
      'cust-signup': () => submitCustSignup(),
      'save-profile': (el) => saveAccountProfile(el),
      // Kept for any stale markup / old bookmarks: the account cards are forms
      // now, so this only fires if a button without a form still exists.
      'change-password': (el) => changeAccountPassword(el),
      'customer-logout': (el) => customerLogout(el),
      'cust-close': () => closeCustModal(),
      'cust-backdrop': (el, e) => { if (e.target === el) closeCustModal(); },
      'desktop-search': () => toggleDesktopSearch(),
      'mobile-search-submit': (el, e) => submitMobileSearch(e),
      'filter-section': (el) => toggleFilterSection(el),
      'tab': (el) => switchTab(el),
      'zoom-close': () => closeImageZoom(),
      'zoom-review-image': (el) => openImageZoomForSrc(el.dataset.src, 'Customer review photo'),
      'remove-review-photo': (el) => removeReviewPhoto(Number(el.dataset.index)),
      // JS-rendered templates (batch C).
      'open-product': (el) => openProductDetail(Number(el.dataset.pid)),
      'quick-add': (el) => quickAdd(Number(el.dataset.pid)),
      'toggle-wish': (el) => toggleWishlist(Number(el.dataset.pid), el),
      'wishlist-remove': (el) => { toggleWishlist(Number(el.dataset.pid)); renderWishlistDrawer(); },
      'detail-angle': (el) => switchDetailAngle(Number(el.dataset.index)),
      'cart-qty': (el) => changeCartQty(Number(el.dataset.index), Number(el.dataset.delta)),
      'cart-remove': (el) => removeFromCart(Number(el.dataset.index)),
    };

    function handleDelegatedAction(el, e) {
      const fn = DELEGATED_ACTIONS[el.dataset.action];
      if (!fn) return;
      if (el.tagName === 'A') e.preventDefault();
      fn(el, e);
    }

    document.addEventListener('click', (e) => {
      if (!e.target || typeof e.target.closest !== 'function') return;
      const hit = e.target.closest('[data-route], [data-action]');
      if (!hit) return;
      if (hit.hasAttribute('data-route')) {
        e.preventDefault();
        handleDelegatedNav(hit);
      } else {
        handleDelegatedAction(hit, e);
      }
    });

    // Forms carry data-form; submit bubbles, so one listener routes all five.
    // Each handler calls preventDefault itself, as before.
    const DELEGATED_FORMS = {
      'newsletter': subscribeNewsletter,
      'tracking': trackOrder,
      'password-reset': submitPasswordReset,
      'account-password': (e) => { e.preventDefault(); changeAccountPassword(document.querySelector('[data-form="account-password"] button[type="submit"]')); },
      // The sign-in / sign-up views are <form>s, so their submit must be
      // cancelled before the async handler runs — otherwise the browser
      // performs a native submit and reloads the page.
      'cust-login': (e) => { e.preventDefault(); submitCustLogin(); },
      'cust-signup': (e) => { e.preventDefault(); submitCustSignup(); },
      'cust-reset-request': submitCustResetRequest,
      'review': submitReview,
      'notify': notifyMe,
    };
    document.addEventListener('submit', (e) => {
      if (!e.target || typeof e.target.closest !== 'function') return;
      const form = e.target.closest('[data-form]');
      if (!form) return;
      const fn = DELEGATED_FORMS[form.dataset.form];
      if (fn) fn(e);
    });

    // Keyboard activation for non-native controls: elements with data-key
    // fire their click path on Enter/Space, exactly like their old inline
    // onkeydown handlers. Native controls are skipped (they fire click on
    // their own), and role=link cards keep their Enter-only behavior via
    // data-key="enter" so Space still scrolls the page.
    document.addEventListener('keydown', (e) => {
      const key = e.key === 'Enter' ? 'enter' : e.key === ' ' ? 'space' : null;
      if (!key) return;
      const t = e.target;
      if (!t || typeof t.closest !== 'function') return;
      if (t.closest('button, a, input, select, textarea')) return;
      const hit = t.closest('[data-key]');
      if (!hit) return;
      if (key === 'space' && hit.dataset.key === 'enter') return;
      e.preventDefault();
      hit.click();
    });

    // Element events that do not delegate through bubbling (or predate the
    // data-action scheme): search fields and the about-page hero fallback.
    // This script runs after the markup, so the elements already exist.
    // Search runs on submit only (Enter, the field's search icon, or the header's
    // search button) — typing no longer re-renders the grid on every keystroke.
    const searchInputEl = document.getElementById('searchInput');
    if (searchInputEl) {
      searchInputEl.addEventListener('keydown', searchKeydown);
      searchInputEl.addEventListener('blur', searchBlur);
    }
    const mobileSearchEl = document.getElementById('mobileSearch');
    if (mobileSearchEl) {
      mobileSearchEl.addEventListener('keydown', mobileSearchKeydown);
    }
    // The magnifier inside each field is part of the search box, so it submits
    // the field it sits in. The desktop one used to be a decorative,
    // pointer-events:none glyph; the mobile one already had a button.
    const searchIconEl = document.getElementById('searchSubmit');
    if (searchIconEl) {
      searchIconEl.addEventListener('click', (e) => {
        e.preventDefault();
        submitDesktopSearch(document.getElementById('searchInput'));
      });
    }
    const aboutHeroImgEl = document.getElementById('aboutHeroImg');
    if (aboutHeroImgEl) {
      aboutHeroImgEl.addEventListener('error', () => {
        aboutHeroImgEl.style.display = 'none';
        document.getElementById('aboutHeroFallback').style.display = 'flex';
      });
    }

    // ================================================================
    // INITIALIZE ALL ENHANCEMENTS
    // ================================================================
    requestAnimationFrame(() => {
      initLazyImages();
    });
  