// Copy-only sync from a Google Drive folder (via Drive for Desktop) to local disk.
//
// SCAN-ONLY mode: syncOnce() scans the local Google Drive mirror folder and lists
// available files (metadata only). No files are uploaded anywhere — images are
// streamed directly from the Google Drive local mirror folder on download.
// Files are never deleted from the source, and existing codes are never overwritten.
const fs = require('fs');
const path = require('path');
const config = require('../config');
const { db, isUniqueViolation } = require('../db');
const { parseCode } = require('./code');

const SOURCE = config.driveSync.source;
const INTERVAL_MS = config.driveSync.intervalMs;
const YEARS = new Set(config.driveSync.years);
const YEAR_RE = /^(19|20)\d{2}$/;
const IMAGE_EXTS = new Set(['.jpg', '.jpeg', '.png', '.webp']);
const MIME_BY_EXT = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp' };

// Safety net: never let an unhandled rejection crash the process
process.on('unhandledRejection', (err) => {
  console.error('Unhandled promise rejection in driveSync:', err);
});

// Files available in Google Drive source (metadata only, not yet in Supabase Storage)
let availableFiles = []; // { code, number, year, fileName, relPath, size, ext, mime }

let sourceMissingLogged = false;
let syncing = false;
let timer = null;
let lastRunAt = null;
let lastError = null;
const logs = [];
const MAX_LOGS = 50;

function log(message) {
  logs.push({ time: new Date().toISOString(), msg: String(message) });
  if (logs.length > MAX_LOGS) logs.splice(0, logs.length - MAX_LOGS);
  console.log(message);
}

// Find an available file by code (from Google Drive source scan)
function getAvailableFile(code) {
  return availableFiles.find((f) => f.code === code);
}

function getStatus() {
  return {
    running: timer !== null,
    syncing,
    source: SOURCE,
    years: [...YEARS],
    intervalMs: INTERVAL_MS,
    lastRunAt,
    lastError,
    availableFiles: availableFiles.map((f) => ({
      code: f.code,
      year: f.year,
      fileName: f.fileName,
      relPath: f.relPath,
      size: f.size,
    })),
    logs: logs.slice(-20),
  };
}

// Scan Google Drive source folder and build available file list (metadata only)
async function scanSource() {
  availableFiles = [];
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
      const srcDir = path.join(SOURCE, year);
      for (const fileName of fs.readdirSync(srcDir).sort()) {
        const srcAbs = path.join(srcDir, fileName);
        if (!fs.statSync(srcAbs).isFile()) continue;

        const parsed = parseCode(path.parse(fileName).name);
        if (!parsed) continue;
        if (parsed.year !== Number(year)) continue;
        if (!IMAGE_EXTS.has(path.extname(fileName).toLowerCase())) continue;

        const ext = path.extname(fileName).slice(1).toLowerCase();
        const stat = fs.statSync(srcAbs);

        availableFiles.push({
          code: parsed.code,
          number: parsed.number,
          year: parsed.year,
          fileName,
          relPath: `${year}/${fileName}`,
          size: stat.size,
          ext,
          mime: MIME_BY_EXT[ext],
        });
      }
    }
    lastRunAt = new Date().toISOString();
    log(`Scan done: ${availableFiles.length} file(s) available in Google Drive source.`);
  } catch (err) {
    lastError = err.message;
    console.error(err);
  }
}

async function syncOnce() {
  if (syncing) return;
  syncing = true;
  try {
    await scanSource();
  } finally {
    syncing = false;
  }
}

function start() {
  if (timer !== null) return false;
  log(`Drive sync watching ${SOURCE} (scan-only, every ${INTERVAL_MS}ms)`);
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

module.exports = { syncOnce, start, stop, getStatus, getAvailableFile };
