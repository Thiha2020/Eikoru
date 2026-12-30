// Normal user (and admin) download by exact code.
// Files are streamed directly from the Google Drive local mirror folder.
// If a file exists on disk but is not yet registered in Supabase, it is
// registered on-the-fly before being served.
const path = require('path');
const express = require('express');
const { parseCode } = require('../lib/code');
const { findByCode, createFile } = require('../db');
const storage = require('../lib/storage');
const driveSync = require('../lib/driveSync');
const config = require('../config');
const { requireLogin } = require('../middleware/requireLogin');
const { lookupByIp, lookupByUser } = require('../middleware/rateLimits');

const router = express.Router();

// Same message for bad format and missing code, so codes can't be probed.
function notFound(res) {
  return res.status(404).json({ error: 'No file with that code' });
}

router.get('/:code/download', lookupByIp, requireLogin, lookupByUser, async (req, res, next) => {
  const parsed = parseCode(req.params.code);
  if (!parsed) return notFound(res);

  // 1. Check if already registered in Supabase database
  let row = await findByCode(parsed.code);

  if (!row) {
    // 2. Not registered yet — check if available in Google Drive source
    const available = driveSync.getAvailableFile(parsed.code);
    if (!available) return notFound(res);

    try {
      // 3. Detect image and register in Supabase DB (lazy registration)
      const srcAbs = path.join(config.driveSync.source, available.relPath);
      const fs = require('fs');
      const buffer = fs.readFileSync(srcAbs);

      const img = await storage.detectImage(buffer);
      if (!img) return notFound(res);

      await createFile({
        code: available.code,
        code_number: available.number,
        code_year: available.year,
        title: null,
        note: null,
        original_name: available.fileName,
        storage_path: available.relPath,
        mime_type: available.mime,
        size_bytes: available.size,
        uploaded_by: req.user ? req.user.id : null,
      });

      // Remove from available list (now registered in DB)
      // driveSync will re-scan and skip it on next cycle since it's in DB

      row = await findByCode(parsed.code);
    } catch (err) {
      console.error(`Failed to register ${available.relPath}:`, err);
      return res.status(500).json({ error: 'Failed to retrieve file from source' });
    }
  }

  if (!row) return notFound(res);

  // 4. Stream file directly from Google Drive local folder
  try {
    res.setHeader('Content-Disposition', `attachment; filename="${parsed.code}${path.extname(row.storage_path)}"`);
    res.setHeader('Content-Type', row.mime_type);
    res.setHeader('Content-Length', row.size_bytes);
    storage.streamFile(row.storage_path, res);
  } catch (err) {
    next(err);
  }
});

module.exports = router;
