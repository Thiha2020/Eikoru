// Removes database rows whose image file no longer exists in data/uploads/.
// Use this after deleting files manually from the folder.
// Usage (from the image-vault folder):  node scripts/prune-missing.js
// Add --dry-run to see what would be removed without changing anything.
const fs = require('fs');
const config = require('../config');
const { db, migrate, transaction } = require('../db');
const { absolutePathFor } = require('../lib/storage');

const dryRun = process.argv.includes('--dry-run');

function main() {
  migrate();

  const rows = db.prepare('SELECT id, code, storage_path FROM files').all();
  const missing = rows.filter((row) => {
    try {
      return !fs.existsSync(absolutePathFor(row.storage_path));
    } catch (_) {
      return true; // path is invalid, so treat the file as missing
    }
  });

  if (missing.length === 0) {
    console.log('No missing files. The database matches the folder.');
    return;
  }

  for (const row of missing) {
    console.log(`${dryRun ? 'WOULD REMOVE' : 'REMOVE'}  ${row.code}  (${row.storage_path})`);
  }

  if (dryRun) {
    console.log(`\nDry run: ${missing.length} row(s) would be removed. Nothing changed.`);
    return;
  }

  transaction(() => {
    const del = db.prepare('DELETE FROM files WHERE id = ?');
    for (const row of missing) del.run(row.id);
  });

  console.log(`\nRemoved ${missing.length} database row(s) for missing files.`);
}

try {
  main();
} catch (err) {
  console.error(err);
  process.exit(1);
}