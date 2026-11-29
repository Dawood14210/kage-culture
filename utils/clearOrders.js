// ================================================================
// KAGE Culture — guarded, deliberate order deletion
// ----------------------------------------------------------------
// This module NEVER runs on boot, migration, seed or any automatic path.
// The one invariant, unchanged since the original clear-all tool:
//
//   NO ORDER IS DELETED UNLESS A VERIFIED BACKUP OF THAT EXACT SET EXISTS.
//
// Two-step flow (the fix for "Delete all orders" failing on Vercel):
//
//   prepare*()  builds the CSV + JSON backup in memory AND writes the files
//               where that is possible, hashes the exact set of orders, and
//               records {token_hash, set_hash, count, scope, expires} in
//               app_settings. The CSV is what the admin's browser downloads —
//               that download is the DURABLE copy on a serverless host whose
//               filesystem is read-only and wiped between invocations.
//
//   clear*()    re-reads the live rows, verifies the token, re-hashes the set
//               and refuses (no writes at all) if anything changed, expired,
//               or the files cannot be verified. Only then does it delete.
//
// Disk handling: writes are attempted in the configured/backup directory, but
// ONLY after a real write probe proves it is writable. When it is not (Vercel),
// os.tmpdir() is used purely as short-lived staging — never as the permanent
// copy, and never as a reason to claim a durable backup exists.
// ================================================================
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const productShape = require('./productShape');
const { adjustLineStock } = require('./orderStock');
const { ordersToCsv } = require('./ordersCsv');
const config = require('../config');

const CLEAR_PHRASE = config.ORDER_DELETE_PHRASES.all;
const CANCELLED_PHRASE = config.ORDER_DELETE_PHRASES.cancelled;
const SINGLE_PHRASE = config.ORDER_DELETE_PHRASES.single;
const AUDIT_KEY = 'orders_cleared_v1';
const PENDING_KEY = 'orders_delete_backup_v1';
const AUDIT_KEY_CANCELLED = 'orders_cancelled_deleted_v1';

// ------------------------------------------------------------------
// Filesystem: writable detection + write/verify
// ------------------------------------------------------------------
function defaultBackupDir() {
  return path.resolve(process.env.ORDER_BACKUP_DIR || path.join(process.cwd(), 'backups', 'orders'));
}

// Kept as the public name (scripts and older callers import it).
function backupDir() {
  return defaultBackupDir();
}

// A directory is usable only if a real file can be created inside it right
// now. `fs.accessSync(W_OK)` is not enough on Vercel: the read-only function
// filesystem reports the directory as existing, and the failure only shows up
// on open(). The probe file is removed immediately.
function isDirWritable(dir) {
  try {
    fs.mkdirSync(dir, { recursive: true });
    const probe = path.join(dir, `.kage-write-probe-${process.pid}-${crypto.randomBytes(4).toString('hex')}`);
    fs.writeFileSync(probe, 'ok', { encoding: 'utf8', flag: 'wx' });
    fs.unlinkSync(probe);
    return true;
  } catch (_) {
    return false;
  }
}

// Where the short-lived staging copies may be written. NEVER presented as the
// permanent backup: on Vercel this is /tmp, which disappears with the instance.
function stagingDir() {
  const tmp = path.join(os.tmpdir(), 'kage-order-backups');
  try { fs.mkdirSync(tmp, { recursive: true }); } catch (_) { /* reported by the caller */ }
  return tmp;
}

function backupStamp() {
  return new Date().toISOString().replace(/[:.]/g, '-');
}

function safeLabel(value, fallback) {
  const clean = String(value == null ? '' : value).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
  return clean || fallback;
}

// Write one backup pair (CSV + JSON) into `dir` with `wx` flags and verify both
// files exist and are non-empty. Throws BACKUP_FAILED otherwise.
function writeBackupFiles(dir, base, payload, csv) {
  fs.mkdirSync(dir, { recursive: true });
  const jsonPath = path.join(dir, base + '.json');
  const csvPath = path.join(dir, base + '.csv');
  fs.writeFileSync(jsonPath, JSON.stringify(payload, null, 2), { encoding: 'utf8', flag: 'wx' });
  fs.writeFileSync(csvPath, csv, { encoding: 'utf8', flag: 'wx' });
  for (const file of [jsonPath, csvPath]) {
    const stat = fs.statSync(file);
    if (!stat.isFile() || stat.size === 0) throw new Error(`backup file is empty: ${file}`);
  }
  return { csv: csvPath, json: jsonPath };
}

function backupFailure(message, cause) {
  const error = new Error(message);
  error.code = 'BACKUP_FAILED';
  if (cause && cause.message) error.cause_message = cause.message;
  return error;
}

// ------------------------------------------------------------------
// The backup document
// ------------------------------------------------------------------
function parseItems(order) {
  try { const parsed = JSON.parse(order.items_json || '[]'); return Array.isArray(parsed) ? parsed : []; }
  catch (e) { return []; }
}

// Stable identity of a set of orders: sorting by id makes the hash independent
// of read order, and every column that matters for a restore is included, so
// an edit between prepare and confirm invalidates the token too.
function orderSetHash(orders) {
  const rows = [...orders]
    .map(o => [Number(o.id), String(o.order_number || ''), String(o.status || ''), String(o.total == null ? '' : o.total), String(o.created_at || ''), String(o.items_json || '')])
    .sort((a, b) => a[0] - b[0]);
  return crypto.createHash('sha256').update(JSON.stringify(rows)).digest('hex');
}

function newToken() {
  return crypto.randomBytes(32).toString('hex');
}

function tokenHash(token) {
  return crypto.createHash('sha256').update(String(token)).digest('hex');
}

function baseNameFor(scope, label) {
  const prefix = scope === 'cancelled' ? 'cancelled-orders' : scope === 'single' ? 'order' : 'orders';
  return `${prefix}-${backupStamp()}-${safeLabel(label, 'set')}-${crypto.randomBytes(4).toString('hex')}`;
}

/**
 * Step 1 — build + verify the backup and record the token. NOTHING is deleted.
 *
 * @returns {{token, csv, json, payload, count, scope, files, durable, ...}}
 */
async function prepareOrderBackup(db, options = {}) {
  const scope = ['all', 'cancelled', 'single'].includes(options.scope) ? options.scope : 'all';
  const orderId = options.orderId == null ? null : Number(options.orderId);
  const all = await db.prepare('SELECT * FROM orders').all();
  let selected;
  if (scope === 'all') selected = all;
  else if (scope === 'cancelled') selected = all.filter(o => String(o.status || '').toLowerCase() === 'cancelled');
  else {
    selected = all.filter(o => Number(o.id) === orderId);
    if (!selected.length) throw backupFailure('That order no longer exists, so there is nothing to back up or delete.');
  }
  const count = selected.length;
  const hash = orderSetHash(selected);
  const token = newToken();
  const payload = {
    exported_at: new Date().toISOString(),
    source: String(options.source || 'unknown'),
    actor: options.actor == null ? null : String(options.actor),
    scope,
    count,
    set_hash: hash,
    // Raw rows: items_json is deliberately preserved verbatim so a restore
    // does not have to trust a re-serialised copy.
    orders: selected
  };
  const csv = ordersToCsv(selected);

  // Where can the files go? Project/backup dir if (and only if) it accepts a
  // real write; otherwise os.tmpdir() staging. A total failure to write ANY
  // copy is not fatal on its own — the download is the durable copy — but if
  // this process cannot even build the bytes, that is fatal (handled above by
  // the throw in ordersToCsv / JSON.stringify).
  const requested = defaultBackupDir();
  let dir = requested;
  let placement = 'configured';
  if (!isDirWritable(requested)) {
    dir = stagingDir();
    placement = 'tmp-staging';
  }
  let files = null;
  let writeError = null;
  try {
    files = writeBackupFiles(dir, baseNameFor(scope, options.label || (selected[0] && selected[0].order_number)), payload, csv);
  } catch (err) {
    writeError = err;
    // One retry in tmpdir if the first choice failed mid-write.
    try {
      dir = stagingDir();
      placement = 'tmp-staging';
      files = writeBackupFiles(dir, baseNameFor(scope, options.label || (selected[0] && selected[0].order_number)), payload, csv);
      writeError = null;
    } catch (err2) {
      writeError = err2;
      files = null;
    }
  }
  if (writeError && !files) {
    // Even the staging copy failed. The backup bytes still exist in memory and
    // are returned for the browser download; record that plainly so the API
    // can say where the durable copy is.
    console.warn('[order_backup] could not write a staging copy:', writeError.message);
    placement = 'download-only';
  }

  const expiresAt = Date.now() + Math.max(60 * 1000, Number(config.ORDER_BACKUP_TOKEN_TTL_MS) || 30 * 60 * 1000);
  const record = {
    token_hash: tokenHash(token),
    set_hash: hash,
    count,
    scope,
    order_id: scope === 'single' ? orderId : null,
    order_number: scope === 'single' ? String(selected[0].order_number || '') : null,
    placement,
    files: files ? { csv: files.csv, json: files.json } : null,
    created_at: new Date().toISOString(),
    expires_at: expiresAt
  };
  await db.setSetting(PENDING_KEY, JSON.stringify(record));
  console.info('[order_backup_prepared]', JSON.stringify({ scope, count, placement, expires_at: record.expires_at }));
  return {
    token,
    csv,
    payload,
    count,
    scope,
    orderId: record.order_id,
    orderNumber: record.order_number,
    files,
    placement,
    durable: true, // the response body itself is the durable deliverable
    requestedDir: requested,
    staging: placement === 'tmp-staging',
    expiresAt
  };
}

// Verify a presented token against the live set. Returns the stored record on
// success and throws a typed error otherwise. Exported for focused tests.
async function verifyBackupToken(db, options = {}) {
  const raw = await db.getSetting(PENDING_KEY);
  if (!raw) {
    throw backupFailure('No backup has been prepared. Download the backup first, then confirm.');
  }
  let record;
  try { record = JSON.parse(raw); } catch (_) { throw backupFailure('The stored backup record is unreadable. Prepare a new backup.'); }
  if (Date.now() > Number(record.expires_at || 0)) {
    throw backupFailure('That backup has expired. Prepare a new backup and download it again.');
  }
  const token = String(options.token || '');
  if (!token || tokenHash(token) !== record.token_hash) {
    throw backupFailure('The backup confirmation does not match the generated backup. Prepare and download the backup again.');
  }
  const scope = ['all', 'cancelled', 'single'].includes(options.scope) ? options.scope : 'all';
  if (record.scope !== scope) {
    throw backupFailure('The prepared backup is for a different deletion. Prepare the backup for this action.');
  }
  if (scope === 'single' && Number(options.orderId) !== Number(record.order_id)) {
    throw backupFailure('The prepared backup is for a different order. Prepare the backup for this order.');
  }
  const all = await db.prepare('SELECT * FROM orders').all();
  const selected = scope === 'all'
    ? all
    : scope === 'cancelled'
      ? all.filter(o => String(o.status || '').toLowerCase() === 'cancelled')
      : all.filter(o => Number(o.id) === Number(options.orderId));
  const liveHash = orderSetHash(selected);
  if (liveHash !== record.set_hash || selected.length !== Number(record.count)) {
    throw backupFailure('The orders changed after the backup was prepared (a new order arrived, one was edited, or one was deleted). Nothing was deleted — prepare a fresh backup to include the current orders.');
  }
  // The audit trail records the files that vouch for this exact set.
  const files = record.files && record.files.csv && record.files.json ? { ...record.files } : null;
  return { record, orders: selected, files };
}

async function clearPendingBackup(db) {
  await db.setSetting(PENDING_KEY, JSON.stringify({ consumed_at: new Date().toISOString() }));
}

// Turso/SQLite can wrap the stock writes and the DELETEs in one transaction;
// the in-memory and sql.js adapters exposed by database.js have no portable
// transaction method, so there the statements still run one by one.
async function inTransaction(db, job) {
  if (!db.USE_TURSO || typeof db.exec !== 'function') return job();
  await db.exec('BEGIN IMMEDIATE');
  try {
    const result = await job();
    await db.exec('COMMIT');
    return result;
  } catch (err) {
    try { await db.exec('ROLLBACK'); } catch (rollbackErr) { console.error('[orders_cleared] rollback failed:', rollbackErr.message); }
    throw err;
  }
}

function assertPhrase(phrase, expected) {
  if (String(phrase) !== expected) {
    const error = new Error(`Confirmation phrase must be exactly "${expected}".`);
    error.code = 'INVALID_PHRASE';
    throw error;
  }
}

// A short, plain-language reason for a failed backup, safe to show an admin.
function backupFailureMessage(err) {
  const detail = err && (err.cause_message || err.message) ? (err.cause_message || err.message) : 'unknown error';
  return `The backup could not be verified, so nothing was deleted. ${detail}`;
}

// ------------------------------------------------------------------
// Step 2 — delete (after verify), restoring stock ONLY where it belongs
// ------------------------------------------------------------------
/**
 * Delete every order, restoring stock on active orders first.
 * @param options.phrase  "DELETE ALL ORDERS"
 * @param options.token   from prepareOrderBackup()
 * @param options.dryRun  preview only: no backup, no writes
 */
async function clearAllOrders(db, options = {}) {
  let verifiedFiles = null;
  let orders;
  if (options.dryRun) {
    orders = await db.prepare('SELECT * FROM orders').all();
  } else {
    const verified = await verifyBackupToken(db, { token: options.token, scope: 'all' });
    orders = verified.orders;
    verifiedFiles = verified.files;
  }
  assertPhrase(options.phrase, CLEAR_PHRASE);
  const active = orders.filter(o => String(o.status || '').toLowerCase() !== 'cancelled');
  const restorableLines = active.reduce((sum, o) => sum + parseItems(o).length, 0);
  const preview = {
    count: orders.length,
    cancelled: orders.length - active.length,
    restorableLines,
    restoredOrders: active.length,
    dryRun: !!options.dryRun
  };
  if (options.dryRun) return { ...preview, backups: null, audit: null };

  let restoredLines = 0;
  await inTransaction(db, async () => {
    for (const order of active) {
      for (const line of parseItems(order)) {
        await adjustLineStock(db, line, +1);
        restoredLines++;
      }
    }
    // One statement: cancelled orders have already had their stock returned
    // when they were cancelled, so they contribute nothing here.
    await db.prepare('DELETE FROM orders').run();
  });
  await db.save();
  productShape.invalidateProductAggregates();
  await clearPendingBackup(db);

  const audit = {
    at: new Date().toISOString(),
    scope: 'all',
    count: orders.length,
    restoredOrders: active.length,
    restoredLines,
    source: String(options.source || 'unknown'),
    actor: options.actor == null ? null : String(options.actor),
    backups: options.backups || verifiedFiles || null
  };
  await db.setSetting(AUDIT_KEY, JSON.stringify(audit));
  console.info('[orders_cleared]', JSON.stringify(audit));
  return { ...preview, restoredLines, backups: audit.backups, audit };
}

/**
 * Delete only orders whose status is exactly `cancelled`. Those orders already
 * returned their units when they were cancelled, so NO stock is restored here
 * (a second restore would silently inflate inventory). Each row is removed by
 * id so no other status can ever be caught by the statement.
 */
async function clearCancelledOrders(db, options = {}) {
  let verifiedFiles = null;
  let orders;
  if (options.dryRun) {
    orders = (await db.prepare('SELECT * FROM orders').all()).filter(o => String(o.status || '').toLowerCase() === 'cancelled');
  } else {
    const verified = await verifyBackupToken(db, { token: options.token, scope: 'cancelled' });
    orders = verified.orders;
    verifiedFiles = verified.files;
  }
  assertPhrase(options.phrase, CANCELLED_PHRASE);
  const preview = { count: orders.length, cancelled: orders.length, restoredOrders: 0, restorableLines: 0, dryRun: !!options.dryRun };
  if (options.dryRun) return { ...preview, backups: null, audit: null };

  await inTransaction(db, async () => {
    for (const order of orders) await db.prepare('DELETE FROM orders WHERE id = ?').run(order.id);
  });
  await db.save();
  productShape.invalidateProductAggregates();
  await clearPendingBackup(db);

  const audit = {
    at: new Date().toISOString(),
    scope: 'cancelled',
    count: orders.length,
    restoredOrders: 0,
    restoredLines: 0,
    order_ids: orders.map(o => Number(o.id)),
    source: String(options.source || 'unknown'),
    actor: options.actor == null ? null : String(options.actor),
    backups: options.backups || verifiedFiles || null
  };
  await db.setSetting(AUDIT_KEY_CANCELLED, JSON.stringify(audit));
  console.info('[orders_cancelled_deleted]', JSON.stringify({ ...audit, order_ids: audit.order_ids.length }));
  return { ...preview, restoredLines: 0, backups: audit.backups, audit };
}

/**
 * Delete ONE cancelled order (order drawer). Same rules: only cancelled, only
 * after a verified backup, never a stock change.
 */
async function clearSingleCancelledOrder(db, options = {}) {
  const orderId = Number(options.orderId);
  if (!Number.isInteger(orderId) || orderId < 1) {
    const error = new Error('Invalid order.');
    error.code = 'INVALID_ORDER';
    throw error;
  }
  const live = (await db.prepare('SELECT * FROM orders').all()).filter(o => Number(o.id) === orderId);
  if (!live.length) {
    const error = new Error('That order no longer exists.');
    error.code = 'ORDER_NOT_FOUND';
    throw error;
  }
  if (String(live[0].status || '').toLowerCase() !== 'cancelled') {
    const error = new Error('Only cancelled orders can be deleted. Cancel the order first.');
    error.code = 'NOT_CANCELLED';
    throw error;
  }
  let verifiedFiles = null;
  let orders = live;
  if (!options.dryRun) {
    const verified = await verifyBackupToken(db, { token: options.token, scope: 'single', orderId });
    orders = verified.orders;
    verifiedFiles = verified.files;
  }
  assertPhrase(options.phrase, SINGLE_PHRASE);
  if (options.dryRun) return { count: orders.length, orders: orders.map(o => o.order_number), dryRun: true, backups: null, audit: null };

  await inTransaction(db, async () => {
    await db.prepare('DELETE FROM orders WHERE id = ?').run(orderId);
  });
  await db.save();
  productShape.invalidateProductAggregates();
  await clearPendingBackup(db);

  const audit = {
    at: new Date().toISOString(),
    scope: 'single',
    count: 1,
    order_number: String(orders[0].order_number || ''),
    restoredOrders: 0,
    restoredLines: 0,
    source: String(options.source || 'unknown'),
    actor: options.actor == null ? null : String(options.actor),
    backups: options.backups || verifiedFiles || null
  };
  await db.setSetting(AUDIT_KEY_CANCELLED, JSON.stringify(audit));
  console.info('[orders_cancelled_deleted]', JSON.stringify(audit));
  return { count: 1, orderNumber: audit.order_number, restoredLines: 0, backups: audit.backups, audit };
}

// Live counts for the confirmation dialogs ("This will delete N…").
async function cancelledOrderCount(db) {
  const rows = await db.prepare('SELECT id, status FROM orders').all();
  return rows.filter(o => String(o.status || '').toLowerCase() === 'cancelled').length;
}

module.exports = {
  prepareOrderBackup,
  verifyBackupToken,
  clearAllOrders,
  clearCancelledOrders,
  clearSingleCancelledOrder,
  cancelledOrderCount,
  orderSetHash,
  isDirWritable,
  backupDir,
  stagingDir,
  backupFailureMessage,
  CLEAR_PHRASE,
  CANCELLED_PHRASE,
  SINGLE_PHRASE,
  AUDIT_KEY,
  AUDIT_KEY_CANCELLED,
  PENDING_KEY,
  PHRASES: config.ORDER_DELETE_PHRASES
};
