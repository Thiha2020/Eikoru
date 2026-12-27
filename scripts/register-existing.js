// Adds database rows for image files already sitting in data/uploads/<year>/.
// Files must be named like 1-2026.jpg. Files are not moved or copied.
// Usage (from the image-vault folder):  node scripts/register-existing.js
const fs = require('fs');
const path = require('path');
const config = require('../config');
const { db, migrate, isUniqueViolation } = require('../db');
const { parseCode } = require('../lib/code');
const { detectImage } = require('../lib/storage');

const MIME_BY_EXT = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp' };

async function main() {
  migrate();

  const insert = db.prepare(`
    INSERT INTO files (code, code_number, code_year, original_name,
                       storage_path, mime_type, size_bytes)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `);

  let added = 0;
  let skipped = 0;

  const yearFolders = fs.readdirSync(config.storageDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && /^\d{4}$/.test(entry.name));

  for (const yearFolder of yearFolders) {
    const folderYear = Number(yearFolder.name);
    const folderPath = path.join(config.storageDir, yearFolder.name);

    for (const fileName of fs.readdirSync(folderPath)) {
      const fullPath = path.join(folderPath, fileName);
      if (!fs.statSync(fullPath).isFile()) continue;

      const parsed = parseCode(path.parse(fileName).name);
      if (!parsed) {
        console.log(`SKIP  ${yearFolder.name}/${fileName}: name must look like 1-2026.jpg`);
        skipped++;
        continue;
      }
      if (parsed.year !== folderYear) {
        console.log(`SKIP  ${yearFolder.name}/${fileName}: code year ${parsed.year} does not match folder`);
        skipped++;
        continue;
      }

      const img = await detectImage(fullPath);
      if (!img) {
        console.log(`SKIP  ${yearFolder.name}/${fileName}: not a JPEG, PNG or WebP image`);
        skipped++;
        continue;
      }

      const ext = path.extname(fileName).slice(1).toLowerCase();
      const relPath = `${yearFolder.name}/${fileName}`;
      const size = fs.statSync(fullPath).size;

      try {
        insert.run(parsed.code, parsed.number, parsed.year, fileName,
          relPath, MIME_BY_EXT[ext] || img.mime, size);
        console.log(`ADD   ${relPath}`);
        added++;
      } catch (err) {
        const reason = isUniqueViolation(err) ? 'code already in database' : err.message;
        console.log(`SKIP  ${relPath}: ${reason}`);
        skipped++;
      }
    }
  }

  console.log(`\nAdded ${added} file(s), skipped ${skipped}.`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});