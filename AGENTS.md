# AGENTS.md — Instructions for AI coding sessions

## Read first, every session

1. **Read `AUDIT.md` at the start of every session.** It is the running security audit +
   fix log: what was already done, what's broken, and the prioritized work queue
   (C1 → H1–H4 → M1–M7 → L1–L7). Continue from the top of the "Remaining work" section
   unless the user says otherwise.

## Project orientation (quick facts)

- **Stack:** Express + vanilla-JS SPA storefront (`public/index.html`) + admin panel
  (`public/admin.html`), dual-backend DB in `database.js` (Turso in prod, sql.js local,
  in-memory fallback), deployed on Vercel serverless (`vercel.json`).
- **Config:** all magic numbers live in `config.js` — use them, don't hardcode.
- **Security invariants (do not regress):**
  - Session identity must come only from `req.session`, populated by
    `cookie-session` after its signature checks. Never decode raw cookie payloads
    in route middleware or trust a base64 payload without the cookie-session
    signature. The legacy `kage.cust` fallback has been removed.
  - Admin/product/order mutation routes require `requireCsrf` + `requireAuth`.
  - One-time data steps (demo seed, seed sale prices, unit-cost backfill) run
    **once per database** via `app_settings` keys — never per cold start. A
    shop's catalogue is owned by the admin panel; never re-seed or re-apply
    prices on boot.
  - `SESSION_SECRET` must be resolved through `utils/secret.js#getSessionSecret()`
    — never inline a `process.env.SESSION_SECRET || '...'` fallback anywhere.
    The dev fallback is allowed only when `NODE_ENV` is exactly `development`
    or `test`; every other case (including unset) exits at boot.

## Session conventions

- Dev server: port 3000 is often occupied — use `PORT=3999 node server.js` for testing.
- Background servers don't survive between tool calls in this environment — run the
  server and its tests in a single shell command, then kill it.
- Repo debris (`.tmp-*`, `screenshot-*.mjs`) is untracked and should stay uncommitted;
  deleting it is on the audit list (L1).
- When a work item from `AUDIT.md` is completed, update `AUDIT.md`: mark the item done
  and record what changed + how it was verified.

## Status snapshot (updated 2026-11-24)

- ✅ **Order-write speed + paged admin list.** Status PATCH responds after the DB
  write; mail is `waitUntil()` on Vercel and a post-response promise locally
  (`whenEmailsSettle()` for tests). Measured responses with a 2 s mail stub:
  **2008/2005/2004 ms → 6/4/3 ms**. Optimistic rows, in-flight `Set`, rollback +
  toast, in-page Cancel confirm, silent (no duplicate email) Undo, 409 stock
  guard, 400 ms debounced stats refresh. `GET /api/orders` paginated (50 default,
  200 max) with Load more + 250 ms server search; CSV unpaginated but searched.
- ✅ **Admin visual pass (light-first).** Grouped sidebar with pending badge and
  compact rail, token-driven KPI tiles, segmented tabs with live counts, dot
  pills/avatars/payment chips, right-hand order drawer with items/address/notes/
  timeline/actions, stacked mobile cards, one toast component with Undo slot,
  rounded token-coloured Chart.js bars with light gridlines and Archivo
  tooltips, login mark. 1440/820/390 screenshots in gitignored
  `screenshots-admin/`; no page overflow. Native confirms/alerts removed from
  admin flows; CSP-safe delegation and `icon()` retained.
- ✅ **Guarded clear-all-orders.** `scripts/clear-orders.js` (`npm run
  clear-orders -- --yes --phrase "DELETE ALL ORDERS"`, `--dry-run`, production
  opt-in env) and Settings → Danger zone → `DELETE /api/orders/all` (own rate
  limiter + `requireCsrf` + `requireAuth` + current password) share
  `utils/clearOrders.js`. CSV+JSON backups are written before any DELETE;
  backup failure aborts. Active order stock restored once via shared
  `adjustLineStock`, cancelled skipped, aggregates invalidated,
  `orders_cleared_v1` audit + `[orders_cleared]` log. Never automatic; not run
  against production. Owner must take a DB backup first. Auto-increment IDs are
  unchanged.
- ✅ **2026-11-25 logo:** the admin sign-in card uses the storefront
  KAGE Culture wordmark (`kage-horizontal-light.svg`, 200px) with a generated
  light-on-dark twin (`kage-horizontal-dark.svg`) swapped in by
  `[data-theme="dark"]`. The old 52px `kage-mark-light.png` emblem is retired.
- ✅ **2026-11-25 follow-up:** Orders status-tab counts are fed by a real
  `ordersByStatus` map from `/api/admin/stats/dashboard` (and refreshed when the
  Orders tab opens), fixing zero counts beside populated lists. Decorative
  sparkline glyphs were removed from all five dashboard KPI tiles; text meta
  labels stay. Full suite still green (176/176 E2E, 87 frontend).
- ✅ **2026-12-02 homepage cards are fully admin-managed:** the strip list
  lives in `app_settings` (`category_cards.list.v1`, falling back to the four
  bundled defaults); the panel adds / edits (name, description, link) / removes
  / restores cards, custom cards use the existing sharp photo pipeline with a
  bundled placeholder until a photo is uploaded. Public `/api/category-cards`
  stays an array (gains `desc`/`href`/`builtIn`); the storefront rebuilds the
  strip only when the payload structurally differs from the shipped markup, so
  the default DOM stays byte-identical. Suite: 187/187 E2E, 90 frontend.
- **Verification:** server + `PORT=3999 npm test` in one shell with cleanup:
  **176/176 E2E, 87 frontend scenarios**, all shared/migration/email suites
  green, admin light/dark 208 contrast pairs each ≥4.5:1 and focus rings green.
  Before/after notes and logs are in `AUDIT.md`.

## Status snapshot (updated 2026-11-23)

- ✅ *(2026-11-23, perf pass)* **Task 1 — category-card photos.** Uploads are
  re-encoded through `utils/categoryCardImage.js` (WebP, longest edge 600 px,
  quality ladder, 300 px variant, 100 KB/48 KB budgets) and published with
  `srcset`/`width`/`height` + a circle-matched `sizes`; corrupt input falls back
  to the old store path. `npm run convert-cards` backfills older photos.
  4105 KB → 403 KB, one tile 3709 KB → 7.2 KB. **Task 2 — phones get the 700 px
  hero** (`(max-width: 640px)` sources + `width`/`height` with `height: auto`):
  96.2 KB → 37.3 KB, identical pixels. **Task 3 — data requests start early**:
  the three boot GETs are issued by the first statements of `storefront.js`,
  anonymous visitors skip `/api/customers/me` via the readable `kage.signed_in`
  hint cookie, `/api/category-cards` uses one settings query and
  `s-maxage=60, swr=300`, and the shell preconnects to the Blob origin. Mobile
  API requests: five at 1589–1878 ms → three at ~1544 ms. Details in `AUDIT.md`
  (2026-11-23 perf entry); `npm test` **169/169**, frontend **81/81**.

- ✅ *(2026-11-23)* Skeleton loading screens + action spinners. Storefront:
  `.skel-card`/`.skel-line` placeholders for empty catalog grids (first load or
  retry only — the seed paint is never replaced), reviews, account order history
  and order tracking, plus a `.spinner` in every async button via
  `setButtonLoading()` (restores the exact original markup) and `.img-skel`
  shimmer on photos until they decode. Admin: list/stat skeletons, `btnLoading()`
  and `busyButton()`, and a fetch-wrapped top progress bar for every API call.
  Details in `AUDIT.md` (2026-11-23 entry); `npm test` **165/165**, frontend
  **80/80**.


- ✅ *(2026-11-23, perf pass)* **Task 4 — first paint no longer waits for the
  stylesheet.** `server.js` inlines `pre-paint.css` + `storefront.css` into one
  `<style>` block (CSP `'sha256-…'` computed at boot from the same, LF-normalised
  bytes), and the two blocking `<link rel="stylesheet">` tags are gone. Slow-4G
  phone: first paint **1184 → 500 ms**, LCP **1184 → 832 ms**, CLS back to
  0.0040 (a 15 px hero jump appeared once paint beat the script's header
  measurement; `:root` now declares `--header-h: 95px`). Details in `AUDIT.md`;
  `npm test` **169/169**, frontend **81/81**.
- ✅ *(2026-11-23, perf pass)* **Task 5 — dead-code audit.** Static reachability
  + Chrome precise coverage (13 routes, every overlay/flow) + DOM-liveness check
  over `public/storefront.js`: 166/166 functions reachable, all 37 delegated
  actions handled, every binding read — the bundle is live code (~68% of its
  bytes execute on a home-page load; the remainder is other routes' code, i.e. a
  code-splitting job, not dead weight). Removed the only dead bits: the
  `renderHomeProductCard` alias, a `newsletterMsg` fallback for an element that
  no longer exists, and a needless `window.` export. Details in `AUDIT.md`;
  `npm test` **169/169**, frontend **81/81**.
- ✅ *(2026-11-23, perf pass)* **Task 6 — accessibility, and why PageSpeed called
  the tree malformed.** Lighthouse's "Accessibility tree is not well-formed" is
  `agent-accessibility-tree`, which fails if any of 34 axe rules fail; two did —
  `button-name` (the two icon-only drawer close buttons) and
  `aria-prohibited-attr` (`#categoryStrip` had an `aria-label` on a generic
  `div`). Both fixed at the source, along with `label-content-name-mismatch` (the
  count is now in the nav buttons' names; product cards are named by their own
  content), `region` (the WhatsApp link sits in a labelled `aside`),
  `aria-dialog-name` (the sign-in card), `link-in-text-block` (inline policy
  links are underlined — the only visible change) and the whole heading outline
  (`page-has-heading-one` + `heading-order` on every route, stylesheet selectors
  retargeted with `:is(h2, h3)` so nothing moves). axe-core 4.14.1 is now **0
  violations across 20 states x 390/1440 px** and the AX probe reports 0
  problems; the two "needs review" contrast items were verified by hand
  (9.57:1 and 6.20:1). A geometry + computed-type diff against `ba934a7`
  proves no visual change. Details in `AUDIT.md`; `npm test` **169/169**,
  frontend **81/81**, a11y suite green.
- ✅ *(2026-11-24, owner request)* **The shop Filter panel lists the navbar's
  categories** (Graphic Tees / Anime Shirts / Pants), not the retired
  Anime-Inspired / Japanese Art / Typography style list. `FILTER_CATEGORIES`
  is derived from `CATEGORY_OPTIONS` and the panel markup is generated from
  it — never hardcode a second category list, and never reintroduce a
  synthetic per-product `style` (the API has no such column; the old
  `id % 3` fallback is what made the fake options look real). The filter
  compares `p.collection`. Category ticks follow the route, and
  `categoryFiltersFollowRoute()` (not a tick count) decides the friendly
  empty state and the active-filter badge; **no tick = no narrowing**.
  Details in `AUDIT.md`; `npm test` **171/171**, frontend **84/84**, a11y
  green.
- ✅ *(2026-11-24, owner request)* **A signed-in customer sees every order they
  own, each one expandable into full detail.** `/account` renders one
  `<button aria-expanded>` card per order over a `hidden` panel with the item
  table (size, qty, unit and line totals), subtotal/delivery/total, payment
  method + reference + verified state, delivery address/phone, notes and a
  tracking link. `sanitizeCustomerOrder()` was widened to include
  `address/city/phone/notes/customer_name/payment_ref/payment_verified/cod_confirmed`
  — keep it an allow-list (`customer_id`/`items_json`/cost/stock stay private).
  A new `GET /api/customers/orders/:number` answers 404 for someone else's
  number (never 403 — no enumeration), 403 while unverified, 401 anonymous.
  The **email-verification gate on the list is intentional**: an unverified
  account may hold a stranger's address, so it gets an empty list plus the
  resend prompt. Never "fix" that by returning rows. Details in `AUDIT.md`;
  `npm test` **171/171**, frontend **84/84**, a11y green.
- ✅ *(2026-11-24, owner request)* **Transactional emails restyled for
  readability.** Every template now goes through `emailShell()` in
  `utils/email.js`: light page, white 600px card, 16px body copy, a client-safe
  font stack (never `'Archivo'` — mail clients cannot load it) and AA/AAA
  colours (the old #8A8578 small print was 3.68:1). The reset template moved
  out of `routes/auth.js` into `passwordResetEmailHtml()`. Keep new emails on
  the shared shell instead of hand-rolling a `<div>` card. Details in
  `AUDIT.md`; `npm test` **170/170**, frontend **84/84**, a11y green.
- ✅ *(2026-11-24, owner request)* **Password reset has a GUI, Enter signs in,
  and every "we emailed you" message says to check spam.** The two
  `prompt()`/`alert()` reset flows became in-page forms (storefront account
  modal `#custResetView`, admin login card `#loginResetView`, both routed
  through the existing `data-form` delegation). Sign-in, sign-up, reset-request,
  admin sign-in and change-password are real `<form>`s now, so Enter submits;
  their async handlers must `preventDefault()` first (a missing call caused a
  native submit + page reload). The spam hint is only on branches that actually
  send, so the anti-enumeration replies stay identical. Details in `AUDIT.md`;
  `npm test` **169/169**, frontend **84/84**, a11y green.
- ✅ *(2026-11-24, owner request)* **Nav links live in the hamburger panel at
  every width.** Phase 2 had re-inlined them above 1023 px; the `≥1024px` row
  layout and `.hamburger { display: none }` are gone, `.nav-links.open` moved
  out of the `max-width: 1023px` block so one rule opens the panel everywhere,
  and the desktop panel is right-aligned to the icon cluster (320 px, 44 px
  rows) with its own search row. Logo, icons, badges, 95 px bar and the
  category strip are untouched; tests assert the list is never
  `display: flex !important` and the hamburger is never hidden. Details in
  `AUDIT.md`; `npm test` **169/169**, frontend **82/82**, a11y green.
- ✅ *(2026-11-24, live-site fix)* **Hero back to its full 16:9 frame.** Removed
  the `max-height: 56vh` clamp on `.hero-media img` (added in `2e0760b`): the
  campaign art is 16:9, so the clamp cropped it to a viewport slice and
  letterboxed the 16:9 spray border; the hero is the art's own 16:9 frame again
  (phones were never clamped and are unchanged), with a test guard against any
  `Nvh` clamp coming back. The header/wordmark is deliberately untouched.
  Details in `AUDIT.md`; `npm test` **169/169**, frontend **81/81**, a11y green.
- ✅ CRITICAL admin auth bypass fixed: `requireAuth` trusts only
  `cookie-session`-verified `req.session`; standalone/forged payloads and the
  legacy `kage.cust` fallback are rejected by the E2E regression suite.
- ✅ **Full audit queue cleared (2026-09-23):** C1 (admin setup gated behind
  `ALLOW_ADMIN_SETUP=true`, atomic insert, storefront auto-setup removed), H1
  (public order endpoint requires phone match), H2 (Vercel without Turso now
  fails loudly at boot — 503, no silent in-memory data loss), H3 (emails awaited
  before responding), H4 (audit clean, multer 2.x, /api/upload fileFilter),
  M1–M7, and L1/L3–L7. Details + verification in `AUDIT.md`.
- ✅ Permanent regression suite: `node tests/e2e.test.js` (14/14) — auth
  middleware, setup gate, order PII phone-gate, stock decrement, CSRF. Run it
  after any auth/order/database change.
- ✅ **Frontend FE-criticals fixed (2026-09-23, later session):** FE-C1 (product cards
  route through `openProductDetail`), FE-C2 (`GET/PUT /api/customers/me` implemented —
  PUT handles both profile + password-change shapes), FE-C3 (Chart.js self-hosted in
  `public/vendor/`, CSP-safe), FE-C4 (`/reset-password` view + flow), FE-H1 (grid attrs
  escaped). Test suite is now **28/28** in `tests/e2e.test.js`.
- ✅ **Wishlist heart UX (2026-09-25):** hearts turn red + pop once when favoriting
  (CSS in `public/index.html`; details in `AUDIT.md`).
- ✅ **Track-order page fixed (2026-09-25):** submit button re-enables after failed
  lookups, cancelled orders show a terminal state (not a live timeline),
  `awaiting_verification` maps to Confirmed with an explainer, dates humanized.
- ✅ **Responsive hardening (2026-09-25):** storefront ≤540px (track timeline stacks
  vertically, checkout rows collapse, nav-dropdown row heights fixed) + ≤360px header
  wrap; admin rows become wrap-cards ≤768px (column legend hidden), `user-scalable=no`
  removed. Suite is now **30/30** in `tests/e2e.test.js`.
- ✅ **Frontend repair (2026-10-10):** admin filters, stock/sale contract, Goofy Wears
  catalog, pagination, API failure state, cart/wishlist persistence, history/deep links,
  return messaging, dialog keyboard access, and dependency advisories addressed.
  Product image writes support Vercel's store-prefixed Blob token and fail clearly
  without storage; `npm test` covers 38 API + 10 DOM-level scenarios, including
  bulk product deletion and Quick Upload stock quantities. See `AUDIT.md`.
- ✅ **Sold-out products remain browsable (2026-10-13):** category/search grids,
  including all-sold-out sales, retain products; cards show SOLD OUT with a dimmed
  image and still open details. Main/sticky detail buttons read Sold Out and
  quantity/size controls disable. Catalog refetches resync open detail,
  wishlist/cart and checkout availability; unavailable cart lines remain visible
  rather than silently disappearing. Admin shows a Sold Out badge, labelled
  In Stock / Sold Out switch and a non-deletion/restock explanation.
  Backend stock/auth/allow-listed payload/atomic-decrement contracts remain
  unchanged. New API tests cover manually sold-out pooled, untracked and
  per-size products, order rejection (including mixed carts), stock preservation,
  zero-stock toggle rejection and restocking. Verification: server on PORT=3999
  and `PORT=3999 npm test` run in one shell with cleanup; all five files pass
  (132/132 API, 31/31 frontend, rate-limit/storefront/migration suites), including
  real-Chromium sold-out card checks at 390px and 1440px. Details in AUDIT.md.
- ✅ **Partial size stock follow-up (2026-10-13):** depleted-product PUT restocking
  re-enables availability when the summed size inventory becomes positive;
  explicit/manual Sold Out pauses remain honored. Unavailable size buttons show
  Sold Out underneath with accessible descriptions; available sizes and the
  product-wide Add-to-Cart stay enabled while any size is buyable. Regression
  coverage includes S=0/M>0/L>0, all-zero depletion, order rejection/acceptance,
  and Chromium label/mobile overflow checks at 360px/1440px. All five files pass
  with PORT=3999 server/test cleanup (133/133 API, 31/31 frontend scenarios).
- ✅ **Targeted audit follow-up (2026-10-13):** REPO-1 legacy favicon files removed
  after repo-wide reference/hash checks; `/favicon.ico` redirects to v2. PERF-2
  unused Zen Brush request removed. PERF-5 was already satisfied on both pages;
  tests enforce swap/preconnect hints. A11Y-5 skip href already matched main;
  main is now programmatically focusable and skip activation focuses it.
  CONTENT-1 Pants/Graphic Tees promotions now require loaded, per-size-aware
  buyable stock (nav, home tiles, existing footer links); no new footer links.
  Hidden nodes reappear on load/refetch/restock. This supersedes the earlier
  always-visible Pants tile requirement; direct empty/sold-out routes still work.
  `PORT=3999 npm test` with server/tests in one shell and cleanup passes all five
  files (133/133 API, 31/31 frontend plus rate-limit/storefront/migration suites),
  including Chromium skip keyboard focus and category stock/deep-link checks.
  Details, verified non-findings and assumptions are recorded in `AUDIT.md`.
- ✅ **A11Y-1 / A11Y-2 (2026-10-13):** owner confirmed preserving the warm/light
  storefront and both admin modes, not converting to dark. Muted/dim/gray and
  semantic/status/inverse foregrounds now pass 4.5:1 on base/tinted/control
  surfaces; decorative accent/background colors stay intact except theme-aware
  admin chart/modal surfaces needed for readable inherited text. Full before/after
  ratios are in `AUDIT.md`. New CSS-token suite checks 498 pairs and text hierarchy.
  Exact 2px/2px `:focus-visible` counterparts cover all 16 storefront / 12 admin
  reset selectors; same-origin `focus-modality.js` keeps rings keyboard-only even
  on pointer-clicked inputs. Chromium tests 40 selector/theme contexts, actual
  text/placeholder contrast, click suppression and Tab rings. `PORT=3999 npm test`
  with server/tests in one shell and cleanup passes all six suites (133/133 API,
  31/31 frontend plus rate-limit/storefront/migration and contrast/focus). This
  does not close remaining dynamic-control/image-backed/physical-device a11y QA.
- ✅ **SEO-2 dynamic sitemap (2026-10-14):** `/sitemap.xml` lists static public content,
  product-backed collection routes and every product detail (including sold-out products),
  with product `<lastmod>` from `updated_at`. Configured 10-minute in-process and HTTP
  caching, XML escaping, and static fallbacks for empty/unavailable databases; Vercel's
  readiness gate still serves sitemap/robots during database outages. `robots.txt`
  references the sitemap and blocks `/admin` and `/api`. `PORT=3999 npm test` passes all
  six suites; E2E validates XML, known and sold-out product URLs, cache headers, private
  URL exclusion, ampersand escaping and the DB-outage fallback.
- ✅ **SEO-1 / SEO-4 / SEO-3 (2026-10-15):** product and collection routes now
  receive server-rendered titles, ~155-character descriptions, canonical, Open Graph
  and Twitter metadata with absolute imagery. Product schema uses the public product
  shape, PKR offers, stock-aware availability and approved-review aggregates/samples;
  BreadcrumbList is emitted for products and collections, Organization is retained,
  and WebSite JSON-LD is present. JSON-LD escapes `<`, unknown numeric products return
  the SPA shell with 404, and client-side titles match server-rendered titles.
  `PORT=3999 npm test` passes all six suites; E2E covers hostile content, schema parsing,
  sold-out availability, approved-only reviews, missing products and unchanged homepage
  metadata. Details in `AUDIT.md`.
- ⬜ Remaining: FE-H2 CSP migration (do not drop unsafe-inline without replacing
  handlers), browser/device visual QA, dynamic-control a11y, FE-M6 typography, L2 media.

### 2026-10-16 — CONV-2 / UX-1 / PERF-3
- ✅ Checkout now presents a compact, labelled COD / secure-checkout / eligible
  7-day returns / WhatsApp support strip beneath Place Order. Keep the return
  phrase qualified: sale/custom items have exclusions and return shipping is
  customer-paid except for defective items; delivery fees are confirmed after
  the order rather than promised as a flat amount.
- ✅ The WhatsApp float is suppressed on product, checkout, cart and wishlist
  drawer surfaces. Real Chromium regression checks cover the actual product,
  cart and checkout actions at 320, 360, 390, 540, 768, 1024 and 1440px.
- ✅ Responsive image fallbacks keep their original paths. The four static
  category photos have 200w/500w WebP candidates plus JPEG `<img>` fallbacks;
  existing hero-700 and about-hero-500 candidates remain. Dynamic images carry
  display dimensions, `sizes` and async decoding; product-card, related/recent
  and cart images retain lazy loading, while the first detail-gallery image is
  eager. Only the first visible grid image and first detail image get high fetch
  priority.
- Product images are normalized on upload (F7): `routes/products.js` persists
  the original via `persistImage()` (local `/uploads` or Vercel Blob) and
  `utils/imageVariants.js#persistImageVariants()` best-effort generates
  400/800/1200px WebP derivatives next to it (sharp, quality 78, never
  upscaling). Any failure logs and continues with the original only — the
  upload contract never breaks. The `products.image_variants` column (additive
  migration) stores a `{url: {400,800,1200}}` map; the public payload ships a
  sanitised copy and the storefront emits `srcset` on product images (grid,
  detail gallery/thumbs, cart, wishlist, checkout). `removeImage()` deletes
  derivatives alongside the original. sharp is only on the upload path.
- Verification: `PORT=3999 npm test` passes all six scripts, including the
  new 31/31 frontend + Chromium scenario set.
