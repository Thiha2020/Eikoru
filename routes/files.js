// Normal user (and admin) download by exact code.
const path = require('path');
const express = require('express');
const { parseCode } = require('../lib/code');
const { findByCode } = require('../db');
const { signedDownloadUrl } = require('../lib/storage');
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

  const row = await findByCode(parsed.code);
  if (!row) return notFound(res);

  try {
    const url = await signedDownloadUrl(row.storage_path, 300);
    res.redirect(url);
  } catch (err) {
    next(err);
  }
});

module.exports = router;
