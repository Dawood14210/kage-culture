#!/usr/bin/env node
// ================================================================
// KAGE Culture — deliberate, one-shot order wipe (local / self-hosted)
// ================================================================
// NEVER called on boot, migration, seed or by any automated job. You must
// pass BOTH switches and the exact phrase:
//
//   npm run clear-orders -- --yes --phrase "DELETE ALL ORDERS"
//
// Preview without writing anything:
//
//   npm run clear-orders -- --yes --phrase "DELETE ALL ORDERS" --dry-run
//
// On production an extra opt-in is required so an accidental shell-history
// replay cannot wipe live data:
//
//   KAGE_CLEAR_ORDERS_PRODUCTION=1 npm run clear-orders -- --yes --phrase "DELETE ALL ORDERS"
//
// The backup-before-delete guarantee is the same as the admin panel's: the CSV
// + JSON pair is written and verified on disk FIRST, and the wipe is refused if
// that cannot happen. A local shell has a writable project directory, so this
// runs exactly as it always did — the difference is that the token step is done
// here, in-process, instead of through two HTTP calls.
// ================================================================
const path = require('node:path');
const db = require('../database');
const {
  prepareOrderBackup,
  clearAllOrders,
  clearCancelledOrders,
  backupDir,
  CLEAR_PHRASE,
  CANCELLED_PHRASE
} = require('../utils/clearOrders');

function usage(message) {
  if (message) console.error(`Refusing to clear orders: ${message}\n`);
  console.error('Usage: npm run clear-orders -- --yes --phrase "DELETE ALL ORDERS" [--dry-run]');
  console.error('       npm run clear-orders -- --yes --phrase "DELETE CANCELLED ORDERS" [--dry-run]');
  process.exitCode = message ? 1 : 0;
}

(async () => {
  const args = process.argv.slice(2);
  const has = (flag) => args.includes(flag);
  const flagValue = (flag) => {
    const i = args.indexOf(flag);
    return i >= 0 ? args[i + 1] : null;
  };
  if (!has('--yes')) return usage('missing --yes');
  const phrase = flagValue('--phrase');
  const scope = phrase === CANCELLED_PHRASE ? 'cancelled' : 'all';
  if (phrase !== CLEAR_PHRASE && phrase !== CANCELLED_PHRASE) {
    // Keep the original single-phrase wording first: the documented command
    // and its historical failure message must stay recognisable.
    return usage(`--phrase must be exactly "${CLEAR_PHRASE}" (or "${CANCELLED_PHRASE}" for cancelled orders only)`);
  }
  if ((process.env.NODE_ENV === 'production' || process.env.VERCEL) && process.env.KAGE_CLEAR_ORDERS_PRODUCTION !== '1') {
    return usage('production needs KAGE_CLEAR_ORDERS_PRODUCTION=1 as an extra deliberate opt-in');
  }
  const dryRun = has('--dry-run');
  if (!process.env.KAGE_DB_FILE && !process.env.TURSO_DATABASE_URL) {
    console.warn('⚠️  No KAGE_DB_FILE / TURSO_DATABASE_URL: this is an in-memory database; the wipe will not persist after exit.');
  }
  await db.init();
  if (dryRun) {
    const result = scope === 'cancelled'
      ? await clearCancelledOrders(db, { phrase, dryRun: true, source: 'cli', actor: 'cli' })
      : await clearAllOrders(db, { phrase, dryRun: true, source: 'cli', actor: 'cli' });
    if (scope === 'cancelled') {
      console.log(`DRY RUN — ${result.count} cancelled order(s) would be deleted; no stock changes. Nothing was written.`);
    } else {
      console.log(`DRY RUN — ${result.count} order(s) would be cleared; ${result.restoredOrders} active order(s) would return ${result.restorableLines} line(s) to stock. Nothing was written.`);
    }
    return;
  }

  // Backup FIRST — a local shell can always write, and if it cannot, nothing
  // is deleted (prepareOrderBackup throws BACKUP_FAILED after a real probe).
  const prepared = await prepareOrderBackup(db, { scope, source: 'cli', actor: 'cli' });
  if (!prepared.files) {
    throw new Error('The backup files could not be written to disk; no orders were deleted.');
  }
  const result = scope === 'cancelled'
    ? await clearCancelledOrders(db, { phrase, token: prepared.token, source: 'cli', actor: 'cli' })
    : await clearAllOrders(db, { phrase, token: prepared.token, source: 'cli', actor: 'cli' });

  if (scope === 'cancelled') {
    console.log(`Deleted ${result.count} cancelled order(s). No stock was changed (cancelling already returned it).`);
  } else {
    console.log(`Cleared ${result.count} order(s). Returned ${result.restoredLines} line(s) to stock on ${result.restoredOrders} active order(s).`);
  }
  console.log(`Backups (keep these!):\n  ${prepared.files ? path.resolve(prepared.files.csv) : '(none written)'}\n  ${prepared.files ? path.resolve(prepared.files.json) : '(none written)'}`);
  console.log(`Backup directory: ${prepared.staging ? backupDir() + ' (not writable — files staged in ' + path.resolve(require('node:os').tmpdir(), 'kage-order-backups') + ')' : backupDir()}`);
})().catch((err) => {
  console.error(`Clear orders failed: ${err.message}`);
  process.exitCode = 1;
});
