// Copy-only sync from a Google Drive folder (via Drive for Desktop) into data/uploads/.
//
// Watches year folders (2026, 2027, ...) under config.driveSync.source. New year
// folders are created in data/uploads/, new code-named images (1-2026.jpg)
// are copied in and registered in the database so they are downloadable by
// code. Files are never deleted, and existing codes are never overwritten.
// Settings come from config.driveSync (DRIVE_SYNC_* env vars, see .env.example).
const fs = require('fs');
const path = require('path');
const config = require('../config');
const { db, isUniqueViolation } = require('../db');
const { parseCode } = require('./code');
const storage = require('./storage');

const SOURCE = config.driveSync.source;
const INTERVAL_MS = config.driveSync.intervalMs;
const YEARS = new Set(config.driveSync.years);
const YEAR_RE = /^(19|20)\d{2}$/;
const IMAGE_EXTS = new Set(['.jpg', '.jpeg', '.png', '.webp']);
const MIME_BY_EXT = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp' };
const MAX_LOGS = 50;

const loggedSkips = new Set();
const logs = [];
let sourceMissingLogged = false;
let syncing = false;
let timer = null;
let lastRunAt = null;
let lastAdded = 0;
let lastError = null;

function log(message) {
  logs.push({ time: new Date().toISOString(), msg: String(message) });
  if (logs.length > MAX_LOGS) logs.splice(0, logs.length - MAX_LOGS);
  console.log(message);
}

function logSkip(key, message) {
  if (loggedSkips.has(key)) return;
  loggedSkips.add(key);
  log(`SKIP  ${message}`);
}

function getStatus() {
  return {
    running: timer !== null,
    syncing,
    source: SOURCE,
    years: [...YEARS],
    intervalMs: INTERVAL_MS,
    lastRunAt,
    lastAdded,
    lastError,
    logs: logs.slice(-20),
  };
}

function registerRow({ code, number, year, fileName, relPath, mime, size }) {
  db.prepare(`
    INSERT INTO files (code, code_number, code_year, original_name,
                       storage_path, mime_type, size_bytes)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(code, number, year, fileName, relPath, mime, size);
}

async function syncFile(yearFolder, fileName) {
  const srcAbs = path.join(SOURCE, yearFolder, fileName);
  const relPath = `${yearFolder}/${fileName}`;
  const stat = fs.statSync(srcAbs);
  const sig = `${srcAbs}|${stat.size}|${stat.mtimeMs}`;

  const parsed = parseCode(path.parse(fileName).name);
  if (!parsed) return logSkip(sig, `${relPath}: name must look like 1-2026.jpg`);
  if (parsed.year !== Number(yearFolder)) {
    return logSkip(sig, `${relPath}: code year does not match folder`);
  }
  if (!IMAGE_EXTS.has(path.extname(fileName).toLowerCase())) {
    return logSkip(sig, `${relPath}: not a JPEG, PNG or WebP image`);
  }

  const existing = db.prepare('SELECT storage_path FROM files WHERE code = ?').get(parsed.code);
  if (existing) {
    if (existing.storage_path !== relPath) {
      logSkip(sig, `${relPath}: code ${parsed.code} already registered as ${existing.storage_path}`);
    }
    return; // already in the vault; never overwrite
  }

  const destAbs = storage.absolutePathFor(relPath);
  let tempPath = null;
  let copiedDest = false;
  try {
    let img;
    let size = stat.size;

    if (fs.existsSync(destAbs)) {
      // File was placed in data/uploads/ by hand: register it as-is.
      img = await storage.detectImage(destAbs);
      size = fs.statSync(destAbs).size;
    } else {
      tempPath = path.join(config.tempDir, `drive-${process.pid}-${parsed.code}${path.extname(fileName).toLowerCase()}`);
      fs.copyFileSync(srcAbs, tempPath);
      img = await storage.detectImage(tempPath);
      if (!img) return logSkip(sig, `${relPath}: not a JPEG, PNG or WebP image (still uploading?)`);
      size = fs.statSync(tempPath).size;
      fs.mkdirSync(path.dirname(destAbs), { recursive: true });
      fs.copyFileSync(tempPath, destAbs, fs.constants.COPYFILE_EXCL);
      copiedDest = true;
    }
    if (!img) return logSkip(sig, `${relPath}: not a JPEG, PNG or WebP image`);

    const ext = path.extname(fileName).slice(1).toLowerCase();
    try {
      registerRow({
        code: parsed.code, number: parsed.number, year: parsed.year,
        fileName, relPath, mime: MIME_BY_EXT[ext] || img.mime, size,
      });
    } catch (err) {
      if (copiedDest) { try { fs.unlinkSync(destAbs); } catch (_) { /* already gone */ } }
      if (isUniqueViolation(err)) return logSkip(sig, `${relPath}: code already in database`);
      throw err;
    }
    lastAdded += 1;
    log(`ADD   ${relPath}`);
  } finally {
    if (tempPath) { try { fs.unlinkSync(tempPath); } catch (_) { /* already moved */ } }
  }
}

async function syncOnce() {
  if (syncing) return;
  syncing = true;
  lastAdded = 0;
  try {
    if (!fs.existsSync(SOURCE)) {
      lastError = `Drive source not found: ${SOURCE}`;
      if (!sourceMissingLogged) {
        log(`ERROR ${lastError} (set DRIVE_SYNC_SOURCE in .env)`);
        sourceMissingLogged = true;
      }
      return;
    }
    sourceMissingLogged = false;
    lastError = null;

    const yearFolders = fs.readdirSync(SOURCE, { withFileTypes: true })
      .filter((e) => e.isDirectory() && YEAR_RE.test(e.name) && (YEARS.size === 0 || YEARS.has(e.name)))
      .map((e) => e.name)
      .sort();

    for (const year of yearFolders) {
      const destDir = storage.absolutePathFor(year);
      if (!fs.existsSync(destDir)) {
        fs.mkdirSync(destDir, { recursive: true });
        log(`NEW FOLDER  data/uploads/${year}/`);
      }
      const srcDir = path.join(SOURCE, year);
      for (const fileName of fs.readdirSync(srcDir).sort()) {
        const srcAbs = path.join(srcDir, fileName);
        if (!fs.statSync(srcAbs).isFile()) continue;
        await syncFile(year, fileName);
      }
    }
    lastRunAt = new Date().toISOString();
    log(`Sync done: ${lastAdded} file(s) added.`);
  } catch (err) {
    lastError = err.message;
    console.error(err);
    throw err;
  } finally {
    syncing = false;
  }
}

function start() {
  if (timer !== null) return false;
  log(`Drive sync watching ${SOURCE} -> ${config.storageDir} (every ${INTERVAL_MS}ms, copy-only)`);
  syncOnce().catch(() => { /* already logged */ });
  timer = setInterval(() => { syncOnce().catch(() => { /* already logged */ }); }, INTERVAL_MS);
  return true;
}

function stop() {
  if (timer === null) return false;
  clearInterval(timer);
  timer = null;
  log('Drive sync stopped.');
  return true;
}

module.exports = { syncOnce, start, stop, getStatus };
