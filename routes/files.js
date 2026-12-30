// Normal user (and admin) download by exact code.
// Files are streamed from Google Drive (source of truth) via a local cache
// under data/cache/. The file must already be registered in Supabase
// (via Drive sync or admin upload) before it can be downloaded.
const path = require('path');
const express = require('express');
const { parseCode } = require('../lib/code');
const { findByCode } = require('../db');
const storage = require('../lib/storage');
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

  // 1. Check if registered in Supabase database
  const row = await findByCode(parsed.code);
  if (!row) return notFound(res);
  if (!row.fileId) return notFound(res);

  // 2. Stream file from Google Drive via local cache
  try {
    const ext = path.extname(row.original_name || row.fileId) || '.jpg';
    res.setHeader('Content-Disposition', `attachment; filename="${parsed.code}${ext}"`);
    res.setHeader('Content-Type', row.mime_type);
    res.setHeader('Content-Length', row.size_bytes);
    storage.streamToResponse(row.fileId, res);
  } catch (err) {
    next(err);
  }
});

module.exports = router;
