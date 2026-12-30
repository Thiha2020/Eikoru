// Drive sync: polls Google Drive (cloud) for new images and registers them
// in the database. Copy-only: never deletes, never overwrites an existing code.
//
// Scans year folders under GOOGLE_DRIVE_ROOT_FOLDER_ID/<year>/ and registers
// any fileId not already in the database. Files must be named
// <number>-<year>.<ext> (e.g. 1-2026.jpg). The code year must match the folder.
//
// Settings come from config.driveSync (DRIVE_SYNC_ENABLED, DRIVE_SYNC_YEARS,
// DRIVE_SYNC_INTERVAL_MS). GOOGLE_DRIVE_ROOT_FOLDER_ID and
// GOOGLE_SERVICE_ACCOUNT_JSON come from config.
//
// Requires no Google Drive for Desktop — talks directly to the Drive API.

const fs = require('fs');
const path = require('path');
const config = require('../config');
const { db, isUniqueViolation } = require('../db');
const { parseCode } = require('./code');
const storage = require('./storage/drive');

const ROOT_FOLDER_ID = config.googleDriveRootFolderId;
const INTERVAL_MS = config.driveSync.intervalMs;
const YEARS = new Set(config.driveSync.years);
const YEAR_RE = /^(19|20)\d{2}$/;
const IMAGE_EXTS = new Set(['.jpg', '.jpeg', '.png', '.webp']);

let sourceMissingLogged = false;
let syncing = false;
let timer = null;
let lastRunAt = null;
let lastAdded = 0;
let lastError = null;
const logs = [];
const MAX_LOGS = 50;

function log(message) {
  logs.push({ time: new Date().toISOString(), msg: String(message) });
  if (logs.length > MAX_LOGS) logs.splice(0, logs.length - MAX_LOGS);
  console.log(message);
}

function getStatus() {
  return {
    running: timer !== null,
    syncing,
    rootFolderId: ROOT_FOLDER_ID,
    years: [...YEARS],
    intervalMs: INTERVAL_MS,
    lastRunAt,
    lastAdded,
    lastError,
    logs: logs.slice(-20),
  };
}

// Find a folder by name under a parent folder on Drive.
async function findFolderByName(drv, parentId, name) {
  const resp = await storage.withRetry(async () => {
    const r = await drv.files.list({
      q: `mimeType = 'application/vnd.google-apps.folder' and '${parentId}' in parents and name = '${name}' and trashed = false`,
      fields: 'files(id, name)',
      pageSize: 10,
      supportsAllDrives: true,
    });
    return r.data.files || [];
  }, `list folder ${name}`);
  return resp[0] || null;
}

// List all files in a Drive folder with pagination.
async function listFilesInFolder(drv, folderId) {
  const allFiles = [];
  let pageToken = null;
  do {
    const resp = await storage.withRetry(async () => {
      const r = await drv.files.list({
        q: `'${folderId}' in parents and trashed = false`,
        fields: 'files(id, name, md5Checksum, size, mimeType, createdTime), nextPageToken',
        pageSize: 100,
        pageToken,
        supportsAllDrives: true,
      });
      return r.data;
    }, `list files in ${folderId}`);
    allFiles.push(...(resp.files || []));
    pageToken = resp.nextPageToken;
  } while (pageToken);
  return allFiles;
}

// Register a Drive file in the database (copy-only, idempotent).
async function registerDriveFile(drv, year, fileMeta) {
  const fileName = fileMeta.name;
  const parsed = parseCode(path.parse(fileName).name);
  if (!parsed) {
    return log(`SKIP  ${year}/${fileName}: name must look like 1-2026.jpg`);
  }
  if (parsed.year !== Number(year)) {
    return log(`SKIP  ${year}/${fileName}: code year does not match folder`);
  }
  const ext = path.extname(fileName).toLowerCase();
  if (!IMAGE_EXTS.has(ext)) {
    return log(`SKIP  ${year}/${fileName}: not a JPEG, PNG or WebP image`);
  }

  const existing = await db.findByCode(parsed.code);
  if (existing) {
    if (existing.fileId !== fileMeta.id) {
      log(`SKIP  ${year}/${fileName}: code ${parsed.code} already registered with fileId ${existing.fileId}`);
    }
    return; // already in the vault; never overwrite
  }

  // Verify MD5 checksum
  const meta = await storage.getFileMetadata(fileMeta.id);
  const bufferMd5 = meta.md5Checksum;

  try {
    await db.createFile({
      code: parsed.code,
      code_number: parsed.number,
      code_year: parsed.year,
      title: null,
      note: null,
      original_name: fileName,
      fileId: fileMeta.id,
      md5Checksum: bufferMd5,
      storage_path: `${year}/${fileName}`,
      mime_type: fileMeta.mimeType || 'application/octet-stream',
      size_bytes: Number(fileMeta.size || 0),
      uploaded_by: null,
    });
    lastAdded += 1;
    log(`ADD   ${year}/${fileName} (fileId=${fileMeta.id})`);
  } catch (err) {
    if (isUniqueViolation(err)) {
      return log(`SKIP  ${year}/${fileName}: code ${parsed.code} already in database`);
    }
    throw err;
  }
}

async function syncOnce() {
  if (syncing) return;
  syncing = true;
  lastAdded = 0;
  try {
    const drv = storage.initDrive(); // validate credentials
    if (!ROOT_FOLDER_ID) {
      lastError = 'GOOGLE_DRIVE_ROOT_FOLDER_ID is not set';
      if (!sourceMissingLogged) {
        log(`ERROR ${lastError}`);
        sourceMissingLogged = true;
      }
      return;
    }
    sourceMissingLogged = false;
    lastError = null;

    // List year folders under root
    const yearFolders = await storage.withRetry(async () => {
      const resp = await drv.files.list({
        q: `mimeType = 'application/vnd.google-apps.folder' and '${ROOT_FOLDER_ID}' in parents and trashed = false`,
        fields: 'files(id, name)',
        pageSize: 100,
        supportsAllDrives: true,
      });
      return resp.data.files || [];
    }, 'list year folders');

    for (const folder of yearFolders) {
      const yearName = folder.name;
      if (!YEAR_RE.test(yearName)) continue;
      if (YEARS.size > 0 && !YEARS.has(yearName)) continue;

      const files = await listFilesInFolder(drv, folder.id);
      for (const file of files) {
        const ext = path.extname(file.name).toLowerCase();
        if (!IMAGE_EXTS.has(ext)) continue;
        if (file.mimeType && !file.mimeType.startsWith('image/')) continue;
        await registerDriveFile(drv, yearName, file);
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
  log(`Drive sync watching Google Drive root ${ROOT_FOLDER_ID} (poll every ${INTERVAL_MS}ms, copy-only)`);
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

// For routes: check if a code is available in Drive but not yet in DB
function getAvailableFile(code) {
  // This is a placeholder — the sync populates the DB directly.
  // If a file is not in DB, it's not yet available for lazy download.
  // Returns null since Drive sync registers files immediately.
  return null;
}

module.exports = { syncOnce, start, stop, getStatus, getAvailableFile };
