// Admin only: file management and user management.
const crypto = require('crypto');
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
  dest: config.tempDir,
  limits: { fileSize: config.maxUploadBytes, files: 1 },
});

const PAGE_SIZE = 25;
const USERNAME_RE = /^[A-Za-z0-9_.-]{3,32}$/;

const FILE_COLUMNS = `id, code, code_number, code_year, title, note, original_name,
  storage_path, mime_type, size_bytes, uploaded_by, created_at, updated_at`;

function findByCode(code) {
  return db.prepare(`SELECT ${FILE_COLUMNS} FROM files WHERE code = ?`).get(code);
}

// Public shape of a file row. storage_path stays server-side.
function toJson(row) {
  return {
    code: row.code,
    year: row.code_year,
    number: row.code_number,
    title: row.title,
    note: row.note,
    original_name: row.original_name,
    mime_type: row.mime_type,
    size_bytes: row.size_bytes,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

function cleanText(value, max) {
  if (value === undefined || value === null) return null;
  const text = String(value).trim().slice(0, max);
  return text || null;
}

function escapeLike(text) {
  return text.replace(/[\\%_]/g, '\\$&');
}

// ---------- Unregistered files ----------
// Files on disk under data/uploads/<year>/ with no database row: skipped by
// sync/uploads because the name does not parse as a code, or never registered.

const UNREG_YEAR_RE = /^(19|20)\d{2}$/;
const UNREG_IMAGE_EXTS = new Set(['.jpg', '.jpeg', '.png', '.webp']);
const MYANMAR_DIGITS_RE = /[၀-၉]/g;

function normalizeDigits(text) {
  return String(text).replace(MYANMAR_DIGITS_RE, (ch) => String(ch.charCodeAt(0) - 0x1040));
}

function suggestFromStem(stem) {
  const normalized = normalizeDigits(stem);
  const direct = /(\d+)\s*-\s*((?:19|20)\d{2})/.exec(normalized);
  if (direct) return parseCode(`${direct[1]}-${direct[2]}`);
  // Fallback for junk between number and year, e.g. 255#-2026, 1100]-2026.
  const num = /(\d+)/.exec(normalized);
  const year = /((?:19|20)\d{2})/.exec(normalized);
  return num && year ? parseCode(`${num[1]}-${year[1]}`) : null;
}

function sha256File(absPath) {
  return crypto.createHash('sha256').update(fs.readFileSync(absPath)).digest('hex');
}

function parseUnregisteredRelPath(raw) {
  if (typeof raw !== 'string') return null;
  const parts = raw.split('/');
  if (parts.length !== 2) return null;
  const [year, fileName] = parts;
  if (!UNREG_YEAR_RE.test(year) || !fileName || fileName !== path.basename(fileName) || fileName.includes('\\')) {
    return null;
  }
  try {
    return { year, fileName, relPath: `${year}/${fileName}`, absPath: storage.absolutePathFor(`${year}/${fileName}`) };
  } catch (_) {
    return null;
  }
}

function analyzeUnregistered(year, fileName) {
  const relPath = `${year}/${fileName}`;
  const absPath = storage.absolutePathFor(relPath);
  const stat = fs.statSync(absPath);
  const ext = path.extname(fileName).toLowerCase();
  const stem = path.parse(fileName).name;
  const parsed = parseCode(stem);
  const candidate = parsed || suggestFromStem(stem);

  const item = {
    year, fileName, relPath, size_bytes: stat.size,
    reason: '', suggestedName: null, suggestedCode: null, canFix: false, duplicateOf: null,
  };
  if (!candidate) {
    item.reason = 'Name must look like <number>-<year> (e.g. 1-2026.jpg)';
    return item;
  }
  item.suggestedCode = candidate.code;
  item.suggestedName = `${candidate.code}${UNREG_IMAGE_EXTS.has(ext) ? ext : '.jpg'}`;

  if (candidate.year !== Number(year)) {
    item.reason = `Code year ${candidate.year} does not match folder ${year}`;
    return item;
  }
  if (!UNREG_IMAGE_EXTS.has(ext)) {
    item.reason = 'Not a JPEG, PNG or WebP image';
    return item;
  }

  const existing = db.prepare('SELECT code, storage_path FROM files WHERE code = ?').get(candidate.code);
  if (existing) {
    const existingAbs = storage.absolutePathFor(existing.storage_path);
    const isDuplicate = fs.existsSync(existingAbs)
      && fs.statSync(existingAbs).size === stat.size
      && sha256File(existingAbs) === sha256File(absPath);
    if (isDuplicate) {
      item.duplicateOf = existing.code;
      item.reason = `Exact duplicate of registered ${existing.code}`;
    } else {
      item.reason = `Code ${candidate.code} already registered as ${existing.storage_path}`;
    }
    return item;
  }

  item.canFix = true;
  item.reason = parsed ? 'Valid name but not registered' : 'Odd name';
  return item;
}

function listUnregisteredFiles() {
  if (!fs.existsSync(config.storageDir)) return [];
  const registered = new Set(db.prepare('SELECT storage_path FROM files').all().map((r) => r.storage_path));
  const items = [];
  const years = fs.readdirSync(config.storageDir, { withFileTypes: true })
    .filter((e) => e.isDirectory() && UNREG_YEAR_RE.test(e.name))
    .map((e) => e.name)
    .sort();
  for (const year of years) {
    const dir = storage.absolutePathFor(year);
    for (const fileName of fs.readdirSync(dir).sort()) {
      const relPath = `${year}/${fileName}`;
      if (registered.has(relPath)) continue;
      if (!fs.statSync(path.join(dir, fileName)).isFile()) continue;
      items.push(analyzeUnregistered(year, fileName));
    }
  }
  return items;
}

router.get('/unregistered-files', (req, res) => {
  res.json({ items: listUnregisteredFiles() });
});

router.post('/unregistered-files/fix', async (req, res, next) => {
  const target = parseUnregisteredRelPath(req.body?.relPath);
  if (!target) return res.status(400).json({ error: 'relPath must look like 2026/<file>' });
  if (!fs.existsSync(target.absPath)) return res.status(404).json({ error: 'File not found' });
  if (db.prepare('SELECT id FROM files WHERE storage_path = ?').get(target.relPath)) {
    return res.status(409).json({ error: 'File is already registered' });
  }
  const item = analyzeUnregistered(target.year, target.fileName);
  if (!item.canFix) return res.status(409).json({ error: `Cannot fix: ${item.reason}` });

  const destRel = `${target.year}/${item.suggestedName}`;
  const destAbs = storage.absolutePathFor(destRel);
  if (destRel !== target.relPath && fs.existsSync(destAbs)) {
    return res.status(409).json({ error: 'A file already exists at the suggested name' });
  }

  try {
    const img = await storage.detectImage(target.absPath);
    if (!img) return res.status(415).json({ error: 'Only JPEG, PNG or WebP images are allowed' });
    const candidate = parseCode(item.suggestedCode);
    let moved = false;
    try {
      transaction(() => {
        db.prepare(`
          INSERT INTO files (code, code_number, code_year, title, note, original_name,
                             storage_path, mime_type, size_bytes, uploaded_by)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(candidate.code, candidate.number, candidate.year, null, null, target.fileName,
          destRel, img.mime, fs.statSync(target.absPath).size, req.user.id);
        if (destRel !== target.relPath) {
          fs.renameSync(target.absPath, destAbs);
          moved = true;
        }
      });
    } catch (err) {
      if (moved) { try { fs.renameSync(destAbs, target.absPath); } catch (_) { /* logged below */ } }
      if (isUniqueViolation(err)) return res.status(409).json({ error: 'That code is already in use' });
      throw err;
    }
    console.log(`Fixed unregistered file ${target.relPath} -> ${destRel}`);
    res.json({ ok: true, code: candidate.code, relPath: destRel });
  } catch (err) {
    next(err);
  }
});

router.delete('/unregistered-files', (req, res) => {
  const target = parseUnregisteredRelPath(req.body?.relPath || req.query.relPath);
  if (!target) return res.status(400).json({ error: 'relPath must look like 2026/<file>' });
  if (db.prepare('SELECT id FROM files WHERE storage_path = ?').get(target.relPath)) {
    return res.status(409).json({ error: 'Registered files must be deleted from the Files tab' });
  }
  if (!fs.existsSync(target.absPath)) return res.status(404).json({ error: 'File not found' });
  fs.unlinkSync(target.absPath);
  console.log(`Deleted unregistered file ${target.relPath}`);
  res.json({ ok: true, relPath: target.relPath });
});

// ---------- Drive sync ----------
// Source path and years come from DRIVE_SYNC_* env vars only; the browser cannot set them.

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

// ---------- Files ----------

router.get('/files', (req, res) => {
  const page = Math.max(1, parseInt(req.query.page, 10) || 1);
  const q = String(req.query.q || '').trim().slice(0, 100);
  const year = String(req.query.year || '').trim();

  const where = [];
  const args = [];
  if (q) {
    where.push("(code LIKE ? ESCAPE '\\' OR title LIKE ? ESCAPE '\\')");
    const pattern = `%${escapeLike(q)}%`;
    args.push(pattern, pattern);
  }
  if (/^(19|20)\d{2}$/.test(year)) {
    where.push('code_year = ?');
    args.push(Number(year));
  }
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';

  const total = db.prepare(`SELECT COUNT(*) AS n FROM files ${whereSql}`).get(...args).n;
  const items = db.prepare(`
    SELECT ${FILE_COLUMNS} FROM files ${whereSql}
    ORDER BY code_year DESC, code_number ASC
    LIMIT ? OFFSET ?
  `).all(...args, PAGE_SIZE, (page - 1) * PAGE_SIZE);

  res.json({
    items: items.map(toJson),
    page,
    pages: Math.max(1, Math.ceil(total / PAGE_SIZE)),
    total,
  });
});

router.get('/files/:code', (req, res) => {
  const parsed = parseCode(req.params.code);
  if (!parsed) return res.status(400).json({ error: 'Code must look like 1-2026' });
  const row = findByCode(parsed.code);
  if (!row) return res.status(404).json({ error: 'No file with that code' });
  res.json(toJson(row));
});

// Admin download: no code lookup, no rate limit.
router.get('/files/:code/download', (req, res, next) => {
  const parsed = parseCode(req.params.code);
  if (!parsed) return res.status(400).json({ error: 'Code must look like 1-2026' });
  const row = findByCode(parsed.code);
  if (!row) return res.status(404).json({ error: 'No file with that code' });
  const abs = storage.absolutePathFor(row.storage_path);
  if (!fs.existsSync(abs)) return res.status(404).json({ error: 'Stored file is missing' });
  res.download(abs, `${row.code}${path.extname(row.storage_path)}`, (err) => {
    if (err && !res.headersSent) next(err);
  });
});

router.post('/files', upload.single('file'), async (req, res, next) => {
  const tmp = req.file;
  try {
    if (!tmp) return res.status(400).json({ error: 'Choose an image file' });

    const parsed = parseCode(req.body.code);
    if (!parsed) return res.status(400).json({ error: 'Code must look like 1-2026' });

    const img = await storage.detectImage(tmp.path);
    if (!img) return res.status(415).json({ error: 'Only JPEG, PNG or WebP images are allowed' });

    const rel = storage.relativePathFor(parsed.year, parsed.code, img.ext);
    const title = cleanText(req.body.title, 200);
    const note = cleanText(req.body.note, 2000);
    const originalName = path.basename(tmp.originalname || 'upload').slice(0, 200);

    let moved = false;
    try {
      // Insert first: the UNIQUE constraint stops a duplicate code before any file is written.
      transaction(() => {
        db.prepare(`
          INSERT INTO files (code, code_number, code_year, title, note, original_name,
                             storage_path, mime_type, size_bytes, uploaded_by)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(parsed.code, parsed.number, parsed.year, title, note, originalName,
          rel, img.mime, tmp.size, req.user.id);
        storage.moveInto(tmp.path, rel);
        moved = true;
      });
    } catch (err) {
      if (moved) storage.deleteFile(rel);
      if (isUniqueViolation(err)) {
        const existing = db.prepare('SELECT code, title FROM files WHERE code = ?').get(parsed.code);
        return res.status(409).json({ error: 'That code is already in use', existing });
      }
      throw err;
    }

    res.status(201).json(toJson(findByCode(parsed.code)));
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
    const row = findByCode(parsed.code);
    if (!row) return res.status(404).json({ error: 'No file with that code' });

    const fields = {};
    if ('title' in req.body) fields.title = cleanText(req.body.title, 200);
    if ('note' in req.body) fields.note = cleanText(req.body.note, 2000);

    let img = null;
    let newRel = row.storage_path;
    if (tmp) {
      img = await storage.detectImage(tmp.path);
      if (!img) return res.status(415).json({ error: 'Only JPEG, PNG or WebP images are allowed' });
      newRel = storage.relativePathFor(row.code_year, row.code_number, img.ext);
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

    const keys = Object.keys(fields);
    const setSql = keys.map((k) => `${k} = ?`).join(', ');
    let moved = false;
    try {
      transaction(() => {
        db.prepare(`UPDATE files SET ${setSql}, updated_at = datetime('now') WHERE id = ?`)
          .run(...keys.map((k) => fields[k]), row.id);
        if (tmp) {
          storage.moveInto(tmp.path, newRel);
          moved = true;
        }
      });
    } catch (err) {
      // If the new image was written and the commit failed, remove it unless it replaced the old file path.
      if (moved && newRel !== row.storage_path) storage.deleteFile(newRel);
      throw err;
    }

    if (tmp && newRel !== row.storage_path) storage.deleteFile(row.storage_path);
    res.json(toJson(findByCode(parsed.code)));
  } catch (err) {
    next(err);
  } finally {
    storage.removeTemp(tmp);
  }
});

// Renumber: the code changes, the file moves on disk, both inside one transaction.
router.patch('/files/:code/code', (req, res, next) => {
  const oldParsed = parseCode(req.params.code);
  const newParsed = parseCode(req.body?.code);
  if (!oldParsed || !newParsed) return res.status(400).json({ error: 'Code must look like 1-2026' });

  const row = findByCode(oldParsed.code);
  if (!row) return res.status(404).json({ error: 'No file with that code' });
  if (newParsed.code === row.code) return res.json(toJson(row));

  const ext = storage.extOf(row.storage_path);
  const newRel = storage.relativePathFor(newParsed.year, newParsed.code, ext);
  const oldAbs = storage.absolutePathFor(row.storage_path);
  const newAbs = storage.absolutePathFor(newRel);

  if (!fs.existsSync(oldAbs)) return res.status(404).json({ error: 'Stored file is missing' });
  if (fs.existsSync(newAbs)) {
    return res.status(409).json({ error: 'A file already exists at the new location on disk' });
  }

  let moved = false;
  try {
    transaction(() => {
      db.prepare(`
        UPDATE files SET code = ?, code_number = ?, code_year = ?, storage_path = ?,
                         updated_at = datetime('now')
        WHERE id = ?
      `).run(newParsed.code, newParsed.number, newParsed.year, newRel, row.id);
      storage.moveInto(oldAbs, newRel);
      moved = true;
    });
  } catch (err) {
    if (moved) {
      try { storage.moveInto(newAbs, row.storage_path); } catch (_) { /* logged below */ }
    }
    if (isUniqueViolation(err)) {
      return res.status(409).json({ error: 'That code is already in use' });
    }
    return next(err);
  }

  res.json(toJson(findByCode(newParsed.code)));
});

router.delete('/files/:code', (req, res, next) => {
  const parsed = parseCode(req.params.code);
  if (!parsed) return res.status(400).json({ error: 'Code must look like 1-2026' });
  const row = findByCode(parsed.code);
  if (!row) return res.status(404).json({ error: 'No file with that code' });

  try {
    transaction(() => {
      db.prepare('DELETE FROM files WHERE id = ?').run(row.id);
    });
  } catch (err) {
    return next(err);
  }
  try {
    storage.deleteFile(row.storage_path);
  } catch (err) {
    console.error(`Row removed but file could not be deleted: ${row.storage_path}`, err);
  }
  res.json({ ok: true });
});

// ---------- Users ----------

function countActiveAdmins() {
  return db.prepare("SELECT COUNT(*) AS n FROM users WHERE role = 'admin' AND is_active = 1").get().n;
}

// Deletes every login session belonging to this user.
function destroySessionsForUser(userId) {
  const rows = db.prepare('SELECT sid, sess FROM sessions').all();
  for (const row of rows) {
    let data;
    try {
      data = JSON.parse(row.sess);
    } catch (_) {
      continue;
    }
    if (Number(data.userId) === Number(userId)) {
      db.prepare('DELETE FROM sessions WHERE sid = ?').run(row.sid);
    }
  }
}
function parseUserId(raw) {
  const id = Number(raw);
  return Number.isInteger(id) && id > 0 ? id : null;
}

router.get('/users', (req, res) => {
  const users = db.prepare(`
    SELECT id, username, role, is_active, created_at FROM users ORDER BY id
  `).all();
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
      const info = db.prepare(`INSERT INTO users (username, password_hash, role) VALUES (?, ?, 'user')`)
        .run(username, hash);
      res.status(201).json({ id: Number(info.lastInsertRowid), username, role: 'user', is_active: true });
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
    const id = parseUserId(req.params.id);
    if (!id) return res.status(400).json({ error: 'Invalid user id' });
    const target = db.prepare('SELECT id, role, is_active FROM users WHERE id = ?').get(id);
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
      if (!active && target.role === 'admin' && target.is_active && countActiveAdmins() <= 1) {
        return res.status(409).json({ error: 'Cannot deactivate the last active admin' });
      }
      updates.is_active = active;
    }
    if (Object.keys(updates).length === 0) {
      return res.status(400).json({ error: 'Nothing to update' });
    }

       const keys = Object.keys(updates);
    db.prepare(`UPDATE users SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`)
      .run(...keys.map((k) => updates[k]), id);

    if (updates.password_hash) destroySessionsForUser(id);

    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});
// Delete many files at once. Body: { "codes": ["1-2026", "2-2026"] }
router.post('/files/delete-many', (req, res, next) => {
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
    transaction(() => {
      for (const code of codes) {
        const row = findByCode(code);
        if (row) {
          db.prepare('DELETE FROM files WHERE id = ?').run(row.id);
          removed.push(row);
        }
      }
    });
  } catch (err) {
    return next(err);
  }

  // Rows are gone at this point. Files that fail to delete from disk are reported, not hidden.
  const notRemovedFromDisk = [];
  for (const row of removed) {
    try {
      storage.deleteFile(row.storage_path);
    } catch (err) {
      console.error(`Row removed but file could not be deleted: ${row.storage_path}`, err);
      notRemovedFromDisk.push(row.code);
    }
  }

  res.json({ deleted: removed.length, not_removed_from_disk: notRemovedFromDisk });
});
router.delete('/users/:id', (req, res, next) => {
  const id = parseUserId(req.params.id);
  if (!id) return res.status(400).json({ error: 'Invalid user id' });
  if (id === req.user.id) return res.status(400).json({ error: 'You cannot delete your own account' });

  const target = db.prepare('SELECT id, role, is_active FROM users WHERE id = ?').get(id);
  if (!target) return res.status(404).json({ error: 'No such user' });
  if (target.role === 'admin' && target.is_active && countActiveAdmins() <= 1) {
    return res.status(409).json({ error: 'Cannot delete the last active admin' });
  }

  try {
    db.prepare('DELETE FROM users WHERE id = ?').run(id);
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

module.exports = router;
