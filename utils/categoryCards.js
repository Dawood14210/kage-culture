// ================================================================
// KAGE CULTURE — Homepage category cards
// ================================================================
// The cards in the home page's category strip. Four cards ship with the
// deploy (each with a bundled photo and its own copy); from the admin panel
// the owner can ADD a card, EDIT a card's name / description / link, REMOVE
// one, and RESTORE a removed built-in — no deploy required.
//
// Storage (all in `app_settings`, so the deploy artefact stays immutable):
//   * `category_cards.list.v1` — the ordered card list as JSON:
//     `[{ id, label, desc, href }, …]`. Missing or malformed → the shipped
//     defaults, so a fresh shop (or a bad write) can never empty the strip.
//     Built-ins are removed by dropping their entry; the four defaults live
//     in code and can always be restored. Custom cards (`custom-…` ids) are
//     deleted outright, photo and all.
//   * `category_card.<id>.image` / `.alt` / `.meta` — the per-card photo
//     override written by the upload route. Bundled photos are never
//     overwritten, which keeps "Reset to default" a single delete (deleting
//     a Blob object is one-way).
//
// The public endpoint resolves the stored list against these overrides; the
// admin list uses the same resolver so the two can never disagree.

const config = require('../config');

// The shipped defaults. `bundled` is the photo relative to public/;
// `defaultAlt` doubles as the card's label in the admin panel; `desc` and
// `href` are the copy the home page tile ships with and the route it links
// to — the starting values for the admin's editable text fields.
const CATEGORY_CARDS = [
  { id: 'graphic-tees',    label: 'Graphic Tees',    desc: 'Bold prints on oversized fits.', href: '/collection/graphic-tees', bundled: '/images/graphic-tees.jpg',    defaultAlt: 'Graphic Tees' },
  { id: 'anime',           label: 'Anime Shirts',    desc: 'Original art on premium cotton.', href: '/collection/anime',        bundled: '/images/anime-shirts.jpg',    defaultAlt: 'Anime Shirts' },
  { id: 'pants',           label: 'Pants',           desc: 'Relaxed fits for every drop.',   href: '/collection/pants',         bundled: '/images/pants.jpg',           defaultAlt: 'Pants' },
  { id: 'custom-stickers', label: 'Custom Stickers', desc: 'Your design, our print.',        href: '/custom-stickers',          bundled: '/images/custom-stickers.jpg', defaultAlt: 'Custom Stickers' }
];

const CATEGORY_CARD_IDS = CATEGORY_CARDS.map(card => card.id);

// The ordered-list setting. Deliberately NOT prefixed `category_card.` so it
// can never be confused with a per-card photo key (the bulk LIKE read below
// still picks it up as a side effect and simply ignores the row).
const CARD_LIST_KEY = 'category_cards.list.v1';

// Card ids: built-ins from CATEGORY_CARDS, custom cards from newCustomCardId().
// Anything else is refused, so a hand-edited setting cannot smuggle in an id
// that collides with a future built-in or breaks the key naming scheme.
const CARD_ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,39}$/;
const CUSTOM_CARD_ID_PATTERN = /^custom-[a-z0-9][a-z0-9-]*$/;

function isBuiltInCardId(id) {
  return CATEGORY_CARD_IDS.includes(id);
}

// Uploaded photos come back either from Vercel Blob (absolute https URL) or the
// local development `/uploads/...` directory. Anything else — including a
// javascript: or data: URL, or a protocol-relative //host/path — is refused, so
// a bad value can never become markup in the storefront.
function isAcceptableImageUrl(value) {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 2048) return false;
  if (trimmed.startsWith('/uploads/')) return !trimmed.includes('..');
  return /^https:\/\/[^\s"'<>]+$/i.test(trimmed);
}

// A card's link ends up in an <a href>. Only two shapes are accepted:
//   * a same-origin internal path (`/collection/anime`, `/custom-stickers`), or
//   * an absolute https:// URL (e.g. the owner's Etsy shop).
// Protocol-relative, scheme-bearing (javascript:, data:, http:), quoted,
// whitespace-containing or traversal values are all refused.
function isAcceptableCardHref(value) {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > config.MAX_CATEGORY_CARD_HREF) return false;
  if (/[\s"'<>`\\|{}]/.test(trimmed)) return false;
  if (trimmed.startsWith('//')) return false;
  if (trimmed.split('/').includes('..')) return false;
  if (/^https:\/\//i.test(trimmed)) return true;
  if (!trimmed.startsWith('/')) return false;
  return /^[A-Za-z0-9/_\-?=&%.#~+,]*$/.test(trimmed.slice(1));
}

// Empty/invalid link → the configured fallback; non-empty but unacceptable →
// null so the route can answer 400 instead of silently rewriting it.
function normalizeCardHref(value, fallback) {
  if (value == null || String(value).trim() === '') return fallback;
  const trimmed = String(value).trim();
  return isAcceptableCardHref(trimmed) ? trimmed : null;
}

// Name/description sanitising: control characters become spaces, whitespace
// collapses, and the result is capped so the two-line tile layout cannot be
// blown out. Returns '' for null/undefined; callers decide whether empty is
// an error (label) or fine (description).
function sanitizeCardText(value, maxLength) {
  if (value == null) return '';
  const cleaned = String(value)
    .replace(/[\u0000-\u001F\u007F]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned.length > maxLength ? cleaned.slice(0, maxLength).trim() : cleaned;
}

function newCustomCardId() {
  return 'custom-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8);
}

function settingKeyFor(cardId) {
  return `category_card.${cardId}.image`;
}

function altKeyFor(cardId) {
  return `category_card.${cardId}.alt`;
}

// Optimisation metadata for an uploaded photo: the real pixel size plus the
// URL of the 300 px variant, both produced by utils/categoryCardImage.js.
// It lives beside the image key so the public endpoint can emit a correct
// srcset without stat-ing the file on every request.
function metaKeyFor(cardId) {
  return `category_card.${cardId}.meta`;
}

// Anything malformed is treated as "no metadata": the card then renders its
// single image with width/height attributes, which is the old behaviour.
function parseCardMeta(raw) {
  let parsed;
  try { parsed = typeof raw === 'string' ? JSON.parse(raw) : raw; } catch (_) { return null; }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  const width = Number(parsed.width);
  const height = Number(parsed.height);
  const out = {
    width: Number.isFinite(width) && width > 0 && width <= 10000 ? Math.round(width) : null,
    height: Number.isFinite(height) && height > 0 && height <= 10000 ? Math.round(height) : null,
    variants: {}
  };
  const variants = parsed.variants && typeof parsed.variants === 'object' && !Array.isArray(parsed.variants) ? parsed.variants : {};
  for (const [w, url] of Object.entries(variants)) {
    if (!/^\d{2,4}$/.test(w)) continue;
    if (!isAcceptableImageUrl(url)) continue;
    out.variants[w] = url.trim();
  }
  return out;
}

// `"<300 url> 300w, <main url> 600w"` — built only from values that survived
// validation, and only when the real width is known. A card with no metadata
// gets no srcset, so older uploads render exactly as before.
function buildSrcset(imageUrl, meta) {
  if (!meta || !meta.width) return null;
  const candidates = Object.entries(meta.variants || {})
    .map(([w, url]) => ({ w: Number(w), url }))
    .filter(c => Number.isFinite(c.w) && c.w > 0 && c.w < meta.width)
    .sort((a, b) => a.w - b.w);
  candidates.push({ w: meta.width, url: imageUrl });
  return candidates.map(c => `${c.url} ${c.w}w`).join(', ');
}

// The four shipped cards as list entries — the fallback whenever the stored
// list is missing or malformed, and the source for "restore".
function defaultCardList() {
  return CATEGORY_CARDS.map(({ id, label, desc, href }) => ({ id, label, desc, href }));
}

function defaultEntryFor(id) {
  const def = CATEGORY_CARDS.find(card => card.id === id);
  return def ? { id: def.id, label: def.label, desc: def.desc, href: def.href } : null;
}

// Validate a stored list. Individual bad entries are dropped (a hand-edited
// setting must not be able to blank the whole strip); an empty array is a
// valid "no cards" state; anything unparseable is null → caller falls back
// to the defaults.
function parseStoredCardList(raw) {
  let parsed;
  try { parsed = typeof raw === 'string' ? JSON.parse(raw) : raw; } catch (_) { return null; }
  if (!Array.isArray(parsed)) return null;
  const seen = new Set();
  const out = [];
  for (const item of parsed) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const id = typeof item.id === 'string' ? item.id.trim() : '';
    if (!CARD_ID_PATTERN.test(id)) continue;
    if (!isBuiltInCardId(id) && !CUSTOM_CARD_ID_PATTERN.test(id)) continue;
    if (seen.has(id)) continue;
    seen.add(id);
    const def = defaultEntryFor(id);
    const label = sanitizeCardText(item.label, config.MAX_CATEGORY_CARD_LABEL) || (def ? def.label : '');
    if (!label) continue; // a custom card without a name is useless — drop it
    const desc = sanitizeCardText(item.desc, config.MAX_CATEGORY_CARD_DESC);
    let href = typeof item.href === 'string' ? item.href.trim() : '';
    if (!isAcceptableCardHref(href)) href = def ? def.href : config.CATEGORY_CARD_DEFAULT_HREF;
    out.push({ id, label, desc, href });
    if (out.length >= config.MAX_CATEGORY_CARDS) break;
  }
  return out;
}

async function readCardList(db) {
  const parsed = parseStoredCardList(await db.getSetting(CARD_LIST_KEY));
  return parsed || defaultCardList();
}

async function saveCardList(db, list) {
  await db.setSetting(CARD_LIST_KEY, JSON.stringify(list));
}

// Where a restored built-in lands: after the last built-in that precedes it in
// the default order, so the strip keeps its shipped relative ordering without
// disturbing the custom cards appended at the end.
function restorePositionInList(list, cardId) {
  const defIndex = CATEGORY_CARD_IDS.indexOf(cardId);
  let pos = 0;
  for (let i = 0; i < list.length; i++) {
    const idx = CATEGORY_CARD_IDS.indexOf(list[i].id);
    if (idx !== -1 && idx < defIndex) pos = i + 1;
  }
  return pos;
}

// One query for every `category_card.%` row instead of a sequential
// getSetting() per card per field (image/alt/meta). On Turso each of those
// was a network hop, which is part of why this endpoint was the slowest
// request in the PageSpeed waterfall. Unexpected shapes and failures fall
// back to the per-key reads, so behaviour is identical if the table or
// adapter misbehaves. (The list key matches the LIKE pattern too; it is
// simply not looked up here.)
async function readStoredOverrides(db, ids) {
  const stored = {};
  let rows = null;
  try {
    rows = await db.prepare('SELECT key, value FROM app_settings WHERE key LIKE ?').all('category_card.%');
  } catch (err) {
    rows = null;
  }
  if (Array.isArray(rows) && rows.length >= 0) {
    const byKey = {};
    for (const row of rows) {
      if (row && typeof row.key === 'string') byKey[row.key] = row.value == null ? null : String(row.value);
    }
    for (const id of ids) {
      stored[id] = {
        image: byKey[settingKeyFor(id)] || null,
        alt: byKey[altKeyFor(id)] || null,
        meta: parseCardMeta(byKey[metaKeyFor(id)])
      };
    }
    return stored;
  }
  for (const id of ids) {
    stored[id] = {
      image: await db.getSetting(settingKeyFor(id)),
      alt: await db.getSetting(altKeyFor(id)),
      meta: parseCardMeta(await db.getSetting(metaKeyFor(id)))
    };
  }
  return stored;
}

// Reads the stored card list and every card's photo override, and resolves
// them into the public payload. Both the admin list and the public endpoint
// go through this, so the two can never disagree about what a card is showing.
async function loadCategoryCards(db) {
  const list = await readCardList(db);
  const stored = await readStoredOverrides(db, list.map(entry => entry.id));
  return resolveCategoryCards(stored, list);
}

// Admin variant: the current cards PLUS the built-ins that were removed (so
// the panel can offer "Restore"). Removed cards keep their stored photo —
// restoring brings the whole card back the way it was.
async function loadCategoryCardsAdmin(db) {
  const list = await readCardList(db);
  const listIds = new Set(list.map(entry => entry.id));
  const removedList = CATEGORY_CARDS
    .filter(card => !listIds.has(card.id))
    .map(({ id, label, desc, href }) => ({ id, label, desc, href }));
  const stored = await readStoredOverrides(db, [...listIds, ...removedList.map(entry => entry.id)]);
  return {
    cards: resolveCategoryCards(stored, list),
    removed: resolveCategoryCards(stored, removedList)
  };
}

// The storefront needs url + alt + copy per card. `stored` is whatever the
// database holds (possibly null); an unusable value falls back to the bundled
// photo (built-ins) or the neutral placeholder (custom cards) rather than
// rendering a broken image. `cardList` is the resolved ordered list; when it
// is omitted the shipped defaults are used, which keeps the old direct-call
// contract intact.
function resolveCategoryCards(storedById, cardList) {
  const byId = storedById || {};
  // An explicitly empty list means "no cards" (the admin deleted them all but
  // one — or a malformed store resolved to none); only a MISSING argument
  // falls back to the shipped defaults, which keeps the old direct-call
  // contract intact.
  const list = Array.isArray(cardList) ? cardList : defaultCardList();
  return list.map(entry => {
    const def = CATEGORY_CARDS.find(card => card.id === entry.id) || null;
    const stored = byId[entry.id] || {};
    const override = isAcceptableImageUrl(stored.image) ? stored.image.trim() : null;
    const image = override || (def ? def.bundled : config.CATEGORY_CARD_PLACEHOLDER);
    // The bundled files already ship their own responsive <picture> crops, so
    // the extra fields only describe an uploaded photo. Consumers must treat
    // srcset/width/height as optional.
    const meta = override ? (stored.meta || null) : null;
    const label = String(entry.label || (def ? def.label : '')).trim() || (def ? def.defaultAlt : 'Card');
    return {
      id: entry.id,
      label,
      desc: String(entry.desc != null ? entry.desc : (def ? def.desc : '')).trim(),
      href: isAcceptableCardHref(entry.href) ? String(entry.href).trim() : (def ? def.href : config.CATEGORY_CARD_DEFAULT_HREF),
      // Built-ins ship with the deploy and can be restored after removal;
      // custom cards are deleted for good. The admin panel words its actions
      // accordingly; the storefront does not need this.
      builtIn: Boolean(def),
      image,
      alt: String(stored.alt || label).trim() || label,
      isCustom: Boolean(override),
      srcset: override ? buildSrcset(image, meta) : null,
      width: meta && meta.width ? meta.width : null,
      height: meta && meta.height ? meta.height : null
    };
  });
}

module.exports = {
  CATEGORY_CARDS,
  CATEGORY_CARD_IDS,
  CARD_LIST_KEY,
  CUSTOM_CARD_ID_PATTERN,
  isBuiltInCardId,
  isAcceptableImageUrl,
  isAcceptableCardHref,
  normalizeCardHref,
  sanitizeCardText,
  newCustomCardId,
  defaultCardList,
  defaultEntryFor,
  parseStoredCardList,
  readCardList,
  saveCardList,
  restorePositionInList,
  settingKeyFor,
  altKeyFor,
  metaKeyFor,
  parseCardMeta,
  buildSrcset,
  loadCategoryCards,
  loadCategoryCardsAdmin,
  resolveCategoryCards
};