// ================================================================
// KAGE Culture — shared order-line stock helpers
// ----------------------------------------------------------------
// Used by status changes (cancel / reactivate) and by the guarded
// clear-orders tool. Keeping one implementation means a cancelled order
// always returns exactly the same units, however it was closed.
// ================================================================
const sizeStock = require('./sizes');
const productOptions = require('./productOptions');
const config = require('../config');

// Put back (direction +1) or take out (direction -1) one order line's units.
// Handles per-(color, size) lines, custom-size-limited lines, per-size lines,
// and legacy shared-pool lines. Custom-size lines without a custom_size_stock_qty
// limit do not touch per-size or shared stock.
async function adjustLineStock(db, it, direction) {
  const qty = Number(it.qty) || 1;
  const p = await db.prepare('SELECT id, stock_qty, colors_enabled, color_stock_enabled, custom_size_enabled, custom_size_stock_qty FROM products WHERE id = ?').get(it.id);
  if (!p) return;

  const isCustom = Boolean(it.custom_size) || String(it.size || '').toLowerCase() === config.CUSTOM_SIZE_TOKEN.toLowerCase();
  if (isCustom) {
    if (p.custom_size_stock_qty == null || p.custom_size_stock_qty === '') return;
    const next = direction > 0
      ? Number(p.custom_size_stock_qty) + qty
      : Math.max(0, Number(p.custom_size_stock_qty) - qty);
    const baseAvail = p.stock_qty == null || Number(p.stock_qty) > 0;
    await db.prepare('UPDATE products SET custom_size_stock_qty = ?, in_stock = ? WHERE id = ?')
      .run(next, direction > 0 || next > 0 || baseAvail ? 1 : 0, p.id);
    return;
  }

  const colorStockOn = Boolean(Number(p.colors_enabled)) && Boolean(Number(p.color_stock_enabled));
  if (colorStockOn && it.color_id) {
    const colorStock = await productOptions.loadColorSizeStock(db, p.id);
    if (!colorStock || !colorStock[it.color_id] || !Object.prototype.hasOwnProperty.call(colorStock[it.color_id], it.size)) return;
    const next = Math.max(0, (Number(colorStock[it.color_id][it.size]) || 0) + direction * qty);
    await db.prepare('UPDATE product_color_size_stock SET stock_qty = ? WHERE product_id = ? AND color_id = ? AND size = ?')
      .run(next, p.id, it.color_id, it.size);
    await productOptions.syncProductColorStock(db, p.id);
    if (direction > 0) await db.prepare('UPDATE products SET in_stock = 1 WHERE id = ?').run(p.id);
    return;
  }

  const perSize = await sizeStock.loadSizeStock(db, p.id);
  if (perSize) {
    if (!Object.prototype.hasOwnProperty.call(perSize, it.size)) return;
    const next = Math.max(0, (perSize[it.size] || 0) + direction * qty);
    await db.prepare('UPDATE product_size_stock SET stock_qty = ? WHERE product_id = ? AND size = ?').run(next, p.id, it.size);
    await sizeStock.syncProductStock(db, p.id);
    if (direction > 0) await db.prepare('UPDATE products SET in_stock = 1 WHERE id = ?').run(p.id);
    return;
  }
  if (p.stock_qty == null) return;
  const newQty = direction > 0 ? Number(p.stock_qty) + qty : Math.max(0, Number(p.stock_qty) - qty);
  const customAvail = Boolean(Number(p.custom_size_enabled)) && (p.custom_size_stock_qty == null || Number(p.custom_size_stock_qty) > 0);
  await db.prepare('UPDATE products SET stock_qty = ?, in_stock = ? WHERE id = ?').run(newQty, direction > 0 || newQty > 0 || customAvail ? 1 : 0, p.id);
}

// Which lines cannot be fully re-taken? Returns [] when every line fits.
// A missing product or size/color row counts as a shortage (nothing to take back).
async function findStockShortages(db, items) {
  const checks = await Promise.all(items.map(async (it) => {
    const qty = Number(it.qty) || 1;
    const product = await db.prepare('SELECT id, name, stock_qty, colors_enabled, color_stock_enabled, custom_size_enabled, custom_size_stock_qty FROM products WHERE id = ?').get(it.id);
    if (!product) return { name: it.name || `product #${it.id}`, size: it.size || null, color: it.color || null, needed: qty, available: null };

    const isCustom = Boolean(it.custom_size) || String(it.size || '').toLowerCase() === config.CUSTOM_SIZE_TOKEN.toLowerCase();
    if (isCustom) {
      if (!Boolean(Number(product.custom_size_enabled))) {
        return { name: product.name, size: 'Custom', color: it.color || null, needed: qty, available: null };
      }
      if (product.custom_size_stock_qty == null || product.custom_size_stock_qty === '') return null;
      const available = Number(product.custom_size_stock_qty) || 0;
      return available < qty ? { name: product.name, size: 'Custom', color: it.color || null, needed: qty, available } : null;
    }

    const colorStockOn = Boolean(Number(product.colors_enabled)) && Boolean(Number(product.color_stock_enabled));
    if (colorStockOn) {
      const colorStock = await productOptions.loadColorSizeStock(db, product.id);
      if (!it.color_id || !colorStock || !colorStock[it.color_id] || !Object.prototype.hasOwnProperty.call(colorStock[it.color_id], it.size)) {
        return { name: product.name, size: it.size || null, color: it.color || null, needed: qty, available: null };
      }
      const available = Number(colorStock[it.color_id][it.size]) || 0;
      return available < qty ? { name: product.name, size: it.size, color: it.color || null, needed: qty, available } : null;
    }

    const perSize = await sizeStock.loadSizeStock(db, product.id);
    if (perSize) {
      if (!Object.prototype.hasOwnProperty.call(perSize, it.size)) return { name: product.name, size: it.size || null, needed: qty, available: null };
      const available = Number(perSize[it.size]) || 0;
      return available < qty ? { name: product.name, size: it.size, needed: qty, available } : null;
    }
    if (product.stock_qty == null) return null;
    const available = Number(product.stock_qty) || 0;
    return available < qty ? { name: product.name, size: it.size || null, needed: qty, available } : null;
  }));
  return checks.filter(Boolean);
}

function shortageMessage(shortages) {
  const detail = shortages.map((s) => {
    const bits = [s.color, s.size ? `size ${s.size}` : null].filter(Boolean).join(', ');
    const label = `"${s.name}"` + (bits ? ` (${bits})` : '');
    return s.available === null
      ? `${label} is no longer stocked`
      : `${label} — ${s.needed} needed, ${s.available} available`;
  }).join('; ');
  return `Cannot reactivate this order: not enough stock — ${detail}. Nothing was changed.`;
}

module.exports = { adjustLineStock, findStockShortages, shortageMessage };
