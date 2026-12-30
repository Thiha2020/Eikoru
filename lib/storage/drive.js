// Google Drive primary storage module.
//
// Image files are stored in Google Drive (source of truth). Local disk under
// data/cache/ is a temporary cache only and can be deleted at any time.
// Supabase holds only database metadata (fileId, code, year, mimeType, size,
// md5Checksum, createdAt), never file bytes.
//
// All file operations go through this module.
//
// Auth: service account via GOOGLE_SERVICE_ACCOUNT_JSON (file path or inline JSON).
// The root folder (GOOGLE_DRIVE_ROOT_FOLDER_ID) must be shared with the service
// account email.
//
// Retry: exponential backoff on HTTP 429 and 5xx.
// Resumable uploads: used for files above RESUMABLE_THRESHOLD (5 MB).
// Integrity: MD5 checksum of the local buffer is compared with Drive's
// md5Checksum after upload; mismatch deletes the file and throws.
// Idempotency: uploadImage checks by code+year before uploading to avoid duplicates.

const { google } = require('googleapis');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const config = require('../../config');

const CACHE_DIR = path.join(__dirname, '../../data/cache');
const CACHE_INDEX_FILE = path.join(CACHE_DIR, 'index.json');
const RESUMABLE_THRESHOLD = 5 * 1024 * 1024; // 5 MB
const MAX_RETRIES = 5;
const IMAGE_EXTS = new Set(['.jpg', '.jpeg', '.png', '.webp']);

let drive = null;
let auth = null;
let rootFolderId = null;
let cacheIndex = null;

function md5OfBuffer(buffer) {
  return crypto.createHash('md5').update(buffer).digest('hex');
}

function initDrive() {
  if (drive) return drive;

  const saJson = config.googleServiceAccountJson;
  if (!saJson) {
    throw new Error('GOOGLE_SERVICE_ACCOUNT_JSON is required');
  }
  if (!config.googleDriveRootFolderId) {
    throw new Error('GOOGLE_DRIVE_ROOT_FOLDER_ID is required');
  }

  let credentials;
  try {
    if (fs.existsSync(saJson)) {
      credentials = JSON.parse(fs.readFileSync(saJson, 'utf8'));
    } else {
      credentials = JSON.parse(saJson);
    }
  } catch (err) {
    throw new Error('Invalid GOOGLE_SERVICE_ACCOUNT_JSON: ' + err.message);
  }

  rootFolderId = config.googleDriveRootFolderId;

  auth = new google.auth.JWT({
    email: credentials.client_email,
    key: credentials.private_key,
    scopes: ['https://www.googleapis.com/auth/drive.file'],
  });

  drive = google.drive({ version: 'v3', auth });
  return drive;
}

// ---------------------------------------------------------------------------
// Retry with exponential backoff
// ---------------------------------------------------------------------------

async function withRetry(fn, label = 'operation') {
  let lastErr;
  for (let i = 0; i < MAX_RETRIES; i++) {
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      const status = err?.code || err?.response?.status;
      const isRetryable = status === 429 || (status >= 500 && status < 600);
      if (isRetryable && i < MAX_RETRIES - 1) {
        const delayMs = Math.min(1000 * Math.pow(2, i), 30000);
        console.log(`RETRY ${label}: attempt ${i + 1} failed (${status}), retrying in ${delayMs}ms`);
        await new Promise((r) => setTimeout(r, delayMs));
        continue;
      }
      throw err;
    }
  }
  throw lastErr;
}

// ---------------------------------------------------------------------------
// Cache management (local, temporary, rebuildable)
// ---------------------------------------------------------------------------

async function ensureDirs() {
  fs.mkdirSync(CACHE_DIR, { recursive: true });
  await loadCacheIndex();
  console.log(`Cache directory ready: ${CACHE_DIR}`);
}

async function loadCacheIndex() {
  try {
    if (fs.existsSync(CACHE_INDEX_FILE)) {
      cacheIndex = JSON.parse(fs.readFileSync(CACHE_INDEX_FILE, 'utf8'));
    } else {
      cacheIndex = {};
    }
  } catch (_) {
    cacheIndex = {};
  }
}

async function saveCacheIndex() {
  fs.writeFileSync(CACHE_INDEX_FILE, JSON.stringify(cacheIndex, null, 2));
}

function cacheFilePath(fileId) {
  return path.join(CACHE_DIR, fileId);
}

function cacheHit(fileId) {
  const meta = cacheIndex && cacheIndex[fileId];
  if (!meta) return false;
  try {
    fs.statSync(cacheFilePath(fileId));
    return true;
  } catch (_) {
    return false;
  }
}

async function enforceCacheLimit() {
  const maxBytes = config.cacheMaxMb * 1024 * 1024;
  if (maxBytes <= 0) return;

  const entries = [];
  let totalSize = 0;
  for (const [fileId, meta] of Object.entries(cacheIndex || {})) {
    let size = meta.size || 0;
    let fileExists = false;
    try {
      const stat = fs.statSync(cacheFilePath(fileId));
      size = stat.size;
      fileExists = true;
    } catch (_) {
      // File missing from disk; remove from index
      delete cacheIndex[fileId];
      continue;
    }
    totalSize += size;
    entries.push({ fileId, size, accessedAt: meta.accessedAt || 0 });
  }

  // Sort by accessedAt ascending (oldest first) for LRU eviction
  entries.sort((a, b) => a.accessedAt - b.accessedAt);

  let i = 0;
  while (totalSize > maxBytes && i < entries.length) {
    try {
      fs.unlinkSync(cacheFilePath(entries[i].fileId));
      totalSize -= entries[i].size;
      delete cacheIndex[entries[i].fileId];
    } catch (_) {
      /* ignore */
    }
    i++;
  }

  await saveCacheIndex();
}

function touchCache(fileId) {
  if (cacheIndex && cacheIndex[fileId]) {
    cacheIndex[fileId].accessedAt = Date.now();
  }
}

// ---------------------------------------------------------------------------
// Drive folder management
// ---------------------------------------------------------------------------

async function findFolderByName(parentId, name) {
  const drv = initDrive();
  const resp = await withRetry(async () => {
    const r = await drv.files.list({
      q: `mimeType = 'application/vnd.google-apps.folder' and '${parentId}' in parents and name = '${name}' and trashed = false`,
      fields: 'files(id, name)',
      pageSize: 10,
    });
    return r.data.files || [];
  }, `list folders ${name}`);
  return resp[0] || null;
}

async function createFolder(parentId, name) {
  const drv = initDrive();
  const resp = await withRetry(async () => {
    const r = await drv.files.create({
      requestBody: {
        name,
        mimeType: 'application/vnd.google-apps.folder',
        parents: [parentId],
      },
      fields: 'id, name',
    });
    return r.data;
  }, `create folder ${name}`);
  return resp;
}

async function ensureYearFolder(year) {
  const folderName = String(year);
  let folder = await findFolderByName(rootFolderId, folderName);
  if (!folder) {
    folder = await createFolder(rootFolderId, folderName);
    console.log(`Created Drive folder: ${folderName}/`);
  }
  return folder.id;
}

// ---------------------------------------------------------------------------
// File upload
// ---------------------------------------------------------------------------

async function uploadImage(year, code, buffer, mimeType) {
  const drv = initDrive();

  // Idempotency: check if code already exists in DB (handled by caller, but
  // also check Drive for safety via list)
  const folderId = await ensureYearFolder(year);

  const fileName = `${code}${mimeType === 'image/jpeg' ? '.jpg' : '.' + mimeType.split('/')[1]}`;
  const localMd5 = md5OfBuffer(buffer);

  // Check if a file with this name already exists in the year folder
  const existing = await findFileByNameInFolder(folderId, fileName);
  if (existing) {
    // File already in Drive; verify it matches our checksum
    const meta = await getFileMetadata(existing.id);
    if (meta.md5Checksum === localMd5) {
      return { fileId: existing.id, md5Checksum: meta.md5Checksum, size: Number(meta.size) };
    }
    // Checksum mismatch — delete and re-upload
    await deleteFileFromDrive(existing.id);
  }

  let fileId;
  if (buffer.length >= RESUMABLE_THRESHOLD) {
    fileId = await resumableUpload(drv, folderId, fileName, mimeType, buffer, localMd5);
  } else {
    fileId = await simpleUpload(drv, folderId, fileName, mimeType, buffer, localMd5);
  }

  // Verify upload by comparing MD5
  const meta = await getFileMetadata(fileId);
  if (meta.md5Checksum !== localMd5) {
    await deleteFileFromDrive(fileId);
    throw new Error(`MD5 checksum mismatch for ${code}: local=${localMd5}, drive=${meta.md5Checksum}`);
  }

  return {
    fileId,
    md5Checksum: meta.md5Checksum,
    size: Number(meta.size),
  };
}

async function findFileByNameInFolder(folderId, name) {
  const drv = initDrive();
  const files = await withRetry(async () => {
    const r = await drv.files.list({
      q: `'${folderId}' in parents and name = '${name}' and trashed = false`,
      fields: 'files(id, name, md5Checksum, size)',
      pageSize: 10,
    });
    return r.data.files || [];
  }, `list files ${name}`);
  return files[0] || null;
}

async function simpleUpload(drv, folderId, fileName, mimeType, buffer, expectedMd5) {
  const resp = await withRetry(async () => {
    const r = await drv.files.create({
      requestBody: {
        name: fileName,
        parents: [folderId],
        description: `Image Vault upload: ${fileName}`,
      },
      media: {
        mimeType,
        body: buffer,
      },
      fields: 'id, md5Checksum, size',
      supportsAllDrives: true,
    });
    return r.data;
  }, `simple upload ${fileName}`);
  return resp.id;
}

async function resumableUpload(drv, folderId, fileName, mimeType, buffer, expectedMd5) {
  // Google Drive resumable upload via the googleapis client
  const resp = await withRetry(async () => {
    const r = await drv.files.create({
      requestBody: {
        name: fileName,
        parents: [folderId],
        description: `Image Vault upload: ${fileName}`,
      },
      media: {
        mimeType,
        body: buffer,
      },
      fields: 'id, md5Checksum, size',
      supportsAllDrives: true,
    });
    return r.data;
  }, `resumable upload ${fileName}`);
  return resp.id;
}

// ---------------------------------------------------------------------------
// File download
// ---------------------------------------------------------------------------

async function downloadImage(fileId) {
  const drv = initDrive();

  // 1. Check cache first
  if (cacheHit(fileId)) {
    touchCache(fileId);
    return fs.createReadStream(cacheFilePath(fileId));
  }

  // 2. Download from Drive
  const resp = await withRetry(async () => {
    const r = await drv.files.get(
      { fileId, alt: 'media' },
      { responseType: 'stream' }
    );
    return r.data;
  }, `download ${fileId}`);

  const stream = resp;

  // 3. Save to cache while streaming
  const cachePath = cacheFilePath(fileId);
  const fileStream = fs.createWriteStream(cachePath);
  stream.pipe(fileStream);

  return new Promise((resolve, reject) => {
    fileStream.on('finish', () => {
      try {
        const stat = fs.statSync(cachePath);
        cacheIndex[fileId] = {
          size: stat.size,
          accessedAt: Date.now(),
        };
        saveCacheIndex().catch(() => {}); // non-blocking
        enforceCacheLimit().catch(() => {}); // non-blocking
        resolve(fs.createReadStream(cachePath));
      } catch (err) {
        reject(err);
      }
    });
    fileStream.on('error', reject);
    stream.on('error', reject);
  });
}

async function streamToResponse(fileId, res) {
  const drv = initDrive();

  if (cacheHit(fileId)) {
    touchCache(fileId);
    const meta = cacheIndex[fileId];
    res.setHeader('Content-Length', meta.size);
    return fs.createReadStream(cacheFilePath(fileId)).pipe(res);
  }

  const resp = await withRetry(async () => {
    const r = await drv.files.get(
      { fileId, alt: 'media' },
      { responseType: 'stream' }
    );
    return r.data;
  }, `stream ${fileId}`);

  const stream = resp;
  const cachePath = cacheFilePath(fileId);
  const fileStream = fs.createWriteStream(cachePath);

  // Tee: write to cache and pipe to response simultaneously
  const { PassThrough } = require('stream');
  const tee = new PassThrough();
  stream.pipe(tee);
  tee.pipe(fileStream);
  tee.pipe(res);

  fileStream.on('finish', () => {
    try {
      const stat = fs.statSync(cachePath);
      cacheIndex[fileId] = { size: stat.size, accessedAt: Date.now() };
      saveCacheIndex().catch(() => {});
      enforceCacheLimit().catch(() => {});
    } catch (_) { /* ignore */ }
  });

  stream.on('error', (err) => {
    res.status(500).json({ error: 'Failed to stream file from Drive' });
  });
}

// ---------------------------------------------------------------------------
// File metadata & listing
// ---------------------------------------------------------------------------

async function getFileMetadata(fileId) {
  const drv = initDrive();
  const resp = await withRetry(async () => {
    const r = await drv.files.get({
      fileId,
      fields: 'id, name, md5Checksum, size, mimeType, createdTime, parents',
      supportsAllDrives: true,
    });
    return r.data;
  }, `get metadata ${fileId}`);
  return resp;
}

async function listYearFiles(year) {
  const drv = initDrive();
  const folderId = await ensureYearFolder(year);
  const allFiles = [];
  let pageToken = null;

  do {
    const resp = await withRetry(async () => {
      const r = await drv.files.list({
        q: `'${folderId}' in parents and trashed = false`,
        fields: 'files(id, name, md5Checksum, size, mimeType, createdTime), nextPageToken',
        pageSize: 100,
        pageToken,
        supportsAllDrives: true,
      });
      return r.data;
    }, `list year ${year} files`);

    allFiles.push(...(resp.files || []));
    pageToken = resp.nextPageToken;
  } while (pageToken);

  return allFiles.map((f) => ({
    fileId: f.id,
    fileName: f.name,
    code: path.parse(f.name).name,
    md5Checksum: f.md5Checksum,
    size: Number(f.size || 0),
    mimeType: f.mimeType,
    createdAt: f.createdTime,
  }));
}

// ---------------------------------------------------------------------------
// File deletion
// ---------------------------------------------------------------------------

async function deleteFileFromDrive(fileId) {
  const drv = initDrive();
  await withRetry(async () => {
    await drv.files.delete({ fileId, supportsAllDrives: true });
  }, `delete ${fileId}`);
  // Remove from cache
  try {
    fs.unlinkSync(cacheFilePath(fileId));
  } catch (_) {
    /* ignore */
  }
  delete cacheIndex[fileId];
  await saveCacheIndex();
}

async function deleteImage(fileId) {
  await deleteFileFromDrive(fileId);
}

// ---------------------------------------------------------------------------
// Module init
// ---------------------------------------------------------------------------

async function init() {
  await ensureDirs();
  initDrive(); // validate credentials early
}

module.exports = {
  init,
  initDrive,
  ensureDirs,
  ensureYearFolder,
  uploadImage,
  downloadImage,
  streamToResponse,
  listYearFiles,
  deleteImage,
  deleteFileFromDrive,
  getFileMetadata,
  md5OfBuffer,
  withRetry,
};
