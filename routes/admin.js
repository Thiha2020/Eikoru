// Admin only: file management and user management.
const fs = require('fs');
const path = require('path');
const express = require('express');
const multer = require('multer');
const bcrypt = require('bcryptjs');
const config = require('../config');
const { db, transaction, isUniqueViolation } = require('../db');
const { parseCode } = require('../lib/code');
const storage = require('../lib/storage');
const driveSync = require('../lib/driveSync');
const { requireLogin } = require('../middleware/requireLogin');
const { requireAdmin } = require('../middleware/requireAdmin');

const router = express.Router();
router.use(requireLogin, requireAdmin);

const upload = multer({
  dest: '/tmp',
  limits: { fileSize: config.maxUploadBytes, files: 1 },
});

const PAGE_SIZE = 25;
const USERNAME_RE = /^[A-Za-z0-9_.-]{3,32}$/;

function cleanText(value, max) {
  if (value === undefined || value === null) return null;
  const text = String(value).trim().slice(0, max);
  return text || null;
}

// ---------- Files ----------

router.get('/files', async (req, res) => {
  const page = Math.max(1, parseInt(req.query.page, 10) || 1);
  const q = String(req.query.q || '').trim().slice(0, 100);
  const year = String(req.query.year || '').trim();

  const { items, total } = await db.listFiles({ q, year, page, pageSize: PAGE_SIZE });

  res.json({
    items,
    page,
    pages: Math.max(1, Math.ceil(total / PAGE_SIZE)),
    total,
  });
});

router.get('/files/:code', async (req, res) => {
  const parsed = parseCode(req.params.code);
  if (!parsed) return res.status(400).json({ error: 'Code must look like 1-2026' });
  const row = await db.findByCode(parsed.code);
  if (!row) return res.status(404).json({ error: 'No file with that code' });
  res.json(row);
});

// Admin download: no code lookup, no rate limit. Streams file from local disk.
router.get('/files/:code/download', async (req, res, next) => {
  const parsed = parseCode(req.params.code);
  if (!parsed) return res.status(400).json({ error: 'Code must look like 1-2026' });
  const row = await db.findByCode(parsed.code);
  if (!row) return res.status(404).json({ error: 'No file with that code' });
  try {
    res.setHeader('Content-Disposition', `attachment; filename="${parsed.code}${path.extname(row.storage_path)}"`);
    res.setHeader('Content-Type', row.mime_type);
    res.setHeader('Content-Length', row.size_bytes);
    storage.streamFile(row.storage_path, res);
  } catch (err) {
    next(err);
  }
});

router.post('/files', upload.single('file'), async (req, res, next) => {
  const tmp = req.file;
  try {
    if (!tmp) return res.status(400).json({ error: 'Choose an image file' });

    const parsed = parseCode(req.body.code);
    if (!parsed) return res.status(400).json({ error: 'Code must look like 1-2026' });

    const buffer = fs.readFileSync(tmp.path);
    const img = await storage.detectImage(buffer);
    if (!img) return res.status(415).json({ error: 'Only JPEG, PNG or WebP images are allowed' });

    const rel = storage.relativePathFor(parsed.year, parsed.code, img.ext);
    const title = cleanText(req.body.title, 200);
    const note = cleanText(req.body.note, 2000);
    const originalName = path.basename(tmp.originalname || 'upload').slice(0, 200);

    try {
      // Insert first: the UNIQUE constraint stops a duplicate code before any file is written.
      await transaction(async () => {
        await db.createFile({
          code: parsed.code,
          code_number: parsed.number,
          code_year: parsed.year,
          title,
          note,
          original_name: originalName,
          storage_path: rel,
          mime_type: img.mime,
          size_bytes: tmp.size,
          uploaded_by: req.user.id,
        });
        await storage.uploadFile(buffer, rel, img.mime);
      });
    } catch (err) {
      if (isUniqueViolation(err)) {
        const existing = await db.findByCode(parsed.code);
        return res.status(409).json({ error: 'That code is already in use', existing });
      }
      throw err;
    }

    const created = await db.findByCode(parsed.code);
    res.status(201).json(created);
  } catch (err) {
    next(err);
  } finally {
    storage.removeTemp(tmp);
  }
});

router.put('/files/:code', upload.single('file'), async (req, res, next) => {
  const tmp = req.file;
  try {
    const parsed = parseCode(req.params.code);
    if (!parsed) return res.status(400).json({ error: 'Code must look like 1-2026' });
    const row = await db.findByCode(parsed.code);
    if (!row) return res.status(404).json({ error: 'No file with that code' });

    const fields = {};
    if ('title' in req.body) fields.title = cleanText(req.body.title, 200);
    if ('note' in req.body) fields.note = cleanText(req.body.note, 2000);

    let newRel = row.storage_path;
    if (tmp) {
      const buffer = fs.readFileSync(tmp.path);
      const img = await storage.detectImage(buffer);
      if (!img) return res.status(415).json({ error: 'Only JPEG, PNG or WebP images are allowed' });
      newRel = storage.relativePathFor(row.code_year, parsed.code, img.ext);
      Object.assign(fields, {
        storage_path: newRel,
        mime_type: img.mime,
        size_bytes: tmp.size,
        original_name: path.basename(tmp.originalname || 'upload').slice(0, 200),
      });
    }

    if (Object.keys(fields).length === 0) {
      return res.status(400).json({ error: 'Nothing to update' });
    }

    let uploadedNew = false;
    try {
      await transaction(async () => {
        await db.updateFile(row.id, fields);
        if (tmp) {
          const buffer = fs.readFileSync(tmp.path);
          const img = await storage.detectImage(buffer);
          await storage.uploadFile(buffer, newRel, img.mime);
          uploadedNew = true;
        }
      });
    } catch (err) {
      if (uploadedNew && newRel !== row.storage_path) {
        try { await storage.deleteFile(newRel); } catch (_) { /* already gone */ }
      }
      throw err;
    }

    if (tmp && newRel !== row.storage_path) {
      try { await storage.deleteFile(row.storage_path); } catch (_) { /* already gone */ }
    }

    const updated = await db.findByCode(parsed.code);
    res.json(updated);
  } catch (err) {
    next(err);
  } finally {
    storage.removeTemp(tmp);
  }
});

// Renumber: the code changes, the file moves in Supabase Storage, both inside one transaction.
router.patch('/files/:code/code', async (req, res, next) => {
  const oldParsed = parseCode(req.params.code);
  const newParsed = parseCode(req.body?.code);
  if (!oldParsed || !newParsed) return res.status(400).json({ error: 'Code must look like 1-2026' });

  const row = await db.findByCode(oldParsed.code);
  if (!row) return res.status(404).json({ error: 'No file with that code' });
  if (newParsed.code === row.code) return res.json(row);

  const ext = storage.extOf(row.storage_path);
  const newRel = storage.relativePathFor(newParsed.year, newParsed.code, ext);

  try {
    await transaction(async () => {
      // Copy the stored file to the new path, then remove the old one.
      const buffer = await storage.downloadFileBuffer(row.storage_path);
      await storage.uploadFile(buffer, newRel, row.mime_type);
      await storage.deleteFile(row.storage_path);

      await db.updateFile(row.id, {
        code: newParsed.code,
        code_number: newParsed.number,
        code_year: newParsed.year,
        storage_path: newRel,
      });
    });
  } catch (err) {
    if (isUniqueViolation(err)) {
      return res.status(409).json({ error: 'That code is already in use' });
    }
    return next(err);
  }

  const updated = await db.findByCode(newParsed.code);
  res.json(updated);
});

router.delete('/files/:code', async (req, res, next) => {
  const parsed = parseCode(req.params.code);
  if (!parsed) return res.status(400).json({ error: 'Code must look like 1-2026' });
  const row = await db.findByCode(parsed.code);
  if (!row) return res.status(404).json({ error: 'No file with that code' });

  try {
    await db.deleteFileRow(row.id);
  } catch (err) {
    return next(err);
  }
  try {
    await storage.deleteFile(row.storage_path);
  } catch (err) {
    console.error(`Row removed but file could not be deleted: ${row.storage_path}`, err);
  }
  res.json({ ok: true });
});

// Delete many files at once. Body: { "codes": ["1-2026", "2-2026"] }
router.post('/files/delete-many', async (req, res, next) => {
  const input = Array.isArray(req.body?.codes) ? req.body.codes : null;
  if (!input || input.length === 0) {
    return res.status(400).json({ error: 'Select at least one file' });
  }
  if (input.length > 500) {
    return res.status(400).json({ error: 'Delete at most 500 files per request' });
  }

  const codes = [...new Set(input.map((raw) => parseCode(raw)?.code).filter(Boolean))];
  const removed = [];

  try {
    for (const code of codes) {
      const row = await db.findByCode(code);
      if (row) {
        await db.deleteFileRow(row.id);
        removed.push(row);
      }
    }
  } catch (err) {
    return next(err);
  }

  const notRemovedFromStorage = [];
  for (const row of removed) {
    try {
      await storage.deleteFile(row.storage_path);
    } catch (err) {
      console.error(`Row removed but file could not be deleted: ${row.storage_path}`, err);
      notRemovedFromStorage.push(row.code);
    }
  }

  res.json({ deleted: removed.length, not_removed_from_storage: notRemovedFromStorage });
});

// ---------- Drive sync ----------

router.get('/drive-sync', (req, res) => {
  res.json(driveSync.getStatus());
});

router.post('/drive-sync/start', (req, res) => {
  driveSync.start();
  res.json(driveSync.getStatus());
});

router.post('/drive-sync/stop', (req, res) => {
  driveSync.stop();
  res.json(driveSync.getStatus());
});

router.post('/drive-sync/sync-now', async (req, res, next) => {
  if (driveSync.getStatus().syncing) {
    return res.status(409).json({ error: 'Sync already running' });
  }
  try {
    await driveSync.syncOnce();
    res.json(driveSync.getStatus());
  } catch (err) {
    next(err);
  }
});

// ---------- Users ----------

router.get('/users', async (req, res) => {
  const users = await db.listUsers();
  res.json(users.map((u) => ({ ...u, is_active: !!u.is_active })));
});

router.post('/users', async (req, res, next) => {
  try {
    const username = String(req.body?.username ?? '').trim();
    const password = String(req.body?.password ?? '');
    if (!USERNAME_RE.test(username)) {
      return res.status(400).json({ error: 'Username: 3-32 letters, digits, dot, dash or underscore' });
    }
    if (password.length < 8 || Buffer.byteLength(password) > 72) {
      return res.status(400).json({ error: 'Password must be 8-72 bytes' });
    }
    const hash = await bcrypt.hash(password, 12);
    try {
      const user = await db.createUser(username, hash, 'user');
      res.status(201).json({ id: user.id, username, role: 'user', is_active: true });
    } catch (err) {
      if (isUniqueViolation(err)) return res.status(409).json({ error: 'That username is taken' });
      throw err;
    }
  } catch (err) {
    next(err);
  }
});

router.patch('/users/:id', async (req, res, next) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'Invalid user id' });
    const target = await db.getUserById(id);
    if (!target) return res.status(404).json({ error: 'No such user' });

    const updates = {};
    if (req.body?.password !== undefined) {
      const password = String(req.body.password);
      if (password.length < 8 || Buffer.byteLength(password) > 72) {
        return res.status(400).json({ error: 'Password must be 8-72 bytes' });
      }
      updates.password_hash = await bcrypt.hash(password, 12);
    }
    if (req.body?.is_active !== undefined) {
      const active = req.body.is_active ? 1 : 0;
      if (!active && target.role === 'admin' && target.is_active && (await db.countActiveAdmins()) <= 1) {
        return res.status(409).json({ error: 'Cannot deactivate the last active admin' });
      }
      updates.is_active = active;
    }
    if (Object.keys(updates).length === 0) {
      return res.status(400).json({ error: 'Nothing to update' });
    }

    await db.updateUser(id, updates);

    if (updates.password_hash) await destroySessionsForUser(id);

    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

router.delete('/users/:id', async (req, res, next) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: 'Invalid user id' });
  if (id === req.user.id) return res.status(400).json({ error: 'You cannot delete your own account' });

  const target = await db.getUserById(id);
  if (!target) return res.status(404).json({ error: 'No such user' });
  if (target.role === 'admin' && target.is_active && (await db.countActiveAdmins()) <= 1) {
    return res.status(409).json({ error: 'Cannot delete the last active admin' });
  }

  try {
    await db.deleteUser(id);
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

// Deletes every login session belonging to this user.
async function destroySessionsForUser(userId) {
  const rows = await db.getAllSessions();
  for (const row of rows) {
    let data;
    try {
      data = JSON.parse(row.sess);
    } catch (_) {
      continue;
    }
    if (Number(data.userId) === Number(userId)) {
      await db.deleteSession(row.sid);
    }
  }
}

module.exports = router;
