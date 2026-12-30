// Local filesystem storage (Google Drive local mirror folder).
// Image files are stored on disk at <storageDir>/<year>/<code>.<ext>.
// Supabase holds only the database metadata.
const fs = require('fs');
const path = require('path');
const sharp = require('sharp');
const config = require('../config');

const EXT_BY_MIME = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };
const MIME_BY_FORMAT = { jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp' };

// Ensure storage directory exists.
function ensureDirs() {
  fs.mkdirSync(config.storageDir, { recursive: true });
  console.log(`Storage directory ready: ${config.storageDir}`);
}

function relativePathFor(year, code, ext) {
  return `${year}/${code}.${ext}`;
}

function extOf(relPath) {
  return path.extname(relPath).slice(1);
}

// Absolute path for a stored file, with path-traversal protection.
function absolutePathFor(relPath) {
  const abs = path.resolve(config.storageDir, relPath);
  if (!abs.startsWith(config.storageDir + path.sep) && abs !== config.storageDir) {
    throw new Error('Refusing path outside storage directory');
  }
  return abs;
}

// Check the real file contents (from a buffer) and return { mime, ext } or null.
async function detectImage(buffer) {
  try {
    const meta = await sharp(buffer, { failOn: 'error' }).metadata();
    const mime = MIME_BY_FORMAT[meta.format];
    if (!mime) return null;
    return { mime, ext: EXT_BY_MIME[mime] };
  } catch (_) {
    return null;
  }
}

// Write a buffer to local disk at the given relative path.
async function uploadFile(buffer, relPath, mimeType) {
  const dest = absolutePathFor(relPath);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.writeFileSync(dest, buffer);
  return relPath;
}

// Read a stored file from local disk as a Buffer.
async function downloadFileBuffer(relPath) {
  const abs = absolutePathFor(relPath);
  return fs.readFileSync(abs);
}

// Stream a stored file from local disk to the HTTP response.
function streamFile(relPath, res) {
  const abs = absolutePathFor(relPath);
  const stream = fs.createReadStream(abs);
  stream.on('error', (err) => {
    res.status(404).json({ error: 'Stored file is missing' });
  });
  stream.pipe(res);
}

// Delete a file from local disk.
async function deleteFile(relPath) {
  const abs = absolutePathFor(relPath);
  try {
    fs.unlinkSync(abs);
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
  }
}

// Cleanup a multer temp file.
function removeTemp(file) {
  if (!file || !file.path) return;
  try { fs.unlinkSync(file.path); } catch (_) { /* already removed */ }
}

module.exports = {
  ensureDirs,
  relativePathFor,
  extOf,
  absolutePathFor,
  detectImage,
  uploadFile,
  downloadFileBuffer,
  streamFile,
  deleteFile,
  removeTemp,
  EXT_BY_MIME,
};
