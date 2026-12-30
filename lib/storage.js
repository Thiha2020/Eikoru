// Storage module — delegates to Google Drive (lib/storage/drive.js).
// Image files live in Google Drive (source of truth). Local disk under
// data/cache/ is a temporary cache only and can be deleted at any time.
// Supabase holds only database metadata, never file bytes.
const sharp = require('sharp');
const drive = require('./storage/drive');

const EXT_BY_MIME = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };
const MIME_BY_FORMAT = { jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp' };

// Ensure cache directory exists and Drive credentials are valid.
async function ensureDirs() {
  await drive.ensureDirs();
  console.log('Storage module initialized (Google Drive primary storage).');
}

// Check real file contents (from a buffer) and return { mime, ext } or null.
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

// Upload an image to Google Drive.
// Returns { fileId, md5Checksum, size }.
async function uploadImage(year, code, buffer, mimeType) {
  return await drive.uploadImage(year, code, buffer, mimeType);
}

// Download an image from Google Drive (via cache).
// Returns a Node.js ReadableStream.
async function downloadImage(fileId) {
  return await drive.downloadImage(fileId);
}

// Stream an image from Google Drive to an HTTP response.
function streamToResponse(fileId, res) {
  return drive.streamToResponse(fileId, res);
}

// List image files in a year folder on Google Drive.
async function listYearFiles(year) {
  return await drive.listYearFiles(year);
}

// Delete an image from Google Drive (admin explicit only).
async function deleteImage(fileId) {
  return await drive.deleteImage(fileId);
}

// Get file metadata from Google Drive.
async function getFileMetadata(fileId) {
  return await drive.getFileMetadata(fileId);
}

// MD5 of a buffer (used for integrity verification).
function md5OfBuffer(buffer) {
  return drive.md5OfBuffer(buffer);
}

// Cleanup a multer temp file.
function removeTemp(file) {
  if (!file || !file.path) return;
  try { fs.unlinkSync(file.path); } catch (_) { /* already removed */ }
}

const fs = require('fs');

module.exports = {
  ensureDirs,
  detectImage,
  uploadImage,
  downloadImage,
  streamToResponse,
  listYearFiles,
  deleteImage,
  getFileMetadata,
  md5OfBuffer,
  removeTemp,
  EXT_BY_MIME,
  // Expose drive module for advanced use
  drive,
};
