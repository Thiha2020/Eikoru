const fs = require('fs');
const path = require('path');
const sharp = require('sharp');
const config = require('../config');

const EXT_BY_MIME = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };
const MIME_BY_FORMAT = { jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp' };

function ensureDirs() {
  fs.mkdirSync(config.storageDir, { recursive: true });
  fs.mkdirSync(config.tempDir, { recursive: true });
}

// Builds "2026/1-2026.jpg". Only call this with a parsed, validated code.
function relativePathFor(year, code, ext) {
  return `${year}/${code}.${ext}`;
}

function absolutePathFor(relPath) {
  const abs = path.resolve(config.storageDir, relPath);
  if (!abs.startsWith(config.storageDir + path.sep)) {
    throw new Error('Refusing path outside storage directory');
  }
  return abs;
}

function extOf(relPath) {
  return path.extname(relPath).slice(1);
}

// Checks the real file contents (not the extension) and returns { mime, ext } or null.
async function detectImage(filePath) {
  try {
    const meta = await sharp(filePath, { failOn: 'error' }).metadata();
    const mime = MIME_BY_FORMAT[meta.format];
    if (!mime) return null;
    return { mime, ext: EXT_BY_MIME[mime] };
  } catch (_) {
    return null;
  }
}

// Moves a file into storage at the given relative path, creating folders as needed.
function moveInto(fromAbs, relPath) {
  const dest = absolutePathFor(relPath);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  try {
    fs.renameSync(fromAbs, dest);
  } catch (err) {
    if (err.code !== 'EXDEV') throw err;
    fs.copyFileSync(fromAbs, dest);
    fs.unlinkSync(fromAbs);
  }
  return dest;
}

function deleteFile(relPath) {
  try {
    fs.unlinkSync(absolutePathFor(relPath));
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
  }
}

function removeTemp(file) {
  if (!file || !file.path) return;
  try { fs.unlinkSync(file.path); } catch (_) { /* already moved or removed */ }
}

module.exports = {
  ensureDirs,
  relativePathFor,
  absolutePathFor,
  extOf,
  detectImage,
  moveInto,
  deleteFile,
  removeTemp,
  EXT_BY_MIME,
};
