// Normal user (and admin) download by exact code.
const fs = require('fs');
const path = require('path');
const express = require('express');
const { db } = require('../db');
const { parseCode } = require('../lib/code');
const { absolutePathFor } = require('../lib/storage');
const { requireLogin } = require('../middleware/requireLogin');
const { lookupByIp, lookupByUser } = require('../middleware/rateLimits');

const router = express.Router();

// Same message for bad format and missing code, so codes can't be probed.
function notFound(res) {
  return res.status(404).json({ error: 'No file with that code' });
}

router.get('/:code/download', lookupByIp, requireLogin, lookupByUser, (req, res, next) => {
  const parsed = parseCode(req.params.code);
  if (!parsed) return notFound(res);

  const row = db.prepare('SELECT code, storage_path FROM files WHERE code = ?').get(parsed.code);
  if (!row) return notFound(res);

  const abs = absolutePathFor(row.storage_path);
  if (!fs.existsSync(abs)) return notFound(res);

  // res.download sets Content-Disposition: attachment; the name comes from the code, not the stored file.
  const downloadName = `${row.code}${path.extname(row.storage_path)}`;
  res.download(abs, downloadName, (err) => {
    if (err && !res.headersSent) next(err);
  });
});

module.exports = router;
