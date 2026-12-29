const fs = require('fs');
const sharp = require('sharp');
const { createClient } = require('@supabase/supabase-js');
const config = require('./config');

const supabase = createClient(config.supabaseUrl, config.supabaseServiceKey);

const EXT_BY_MIME = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };
const MIME_BY_FORMAT = { jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp' };

// Ensure the storage bucket exists on first start.
async function ensureBucket() {
  const { data: buckets } = await supabase.storage.listBuckets();
  if (!buckets || !buckets.find((b) => b.name === config.storageBucket)) {
    const { error } = await supabase.storage.createBucket(config.storageBucket, { public: false });
    if (error) throw error;
  }
  console.log(`Storage bucket "${config.storageBucket}" ready.`);
}

function relativePathFor(year, code, ext) {
  return `${year}/${code}.${ext}`;
}

function extOf(relPath) {
  return pathExt(relPath).slice(1);
}

function pathExt(relPath) {
  return relPath.slice(relPath.lastIndexOf('.'));
}

// Checks the real file contents (from a buffer) and returns { mime, ext } or null.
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

// Upload a buffer to Supabase Storage at the given logical path.
async function uploadFile(buffer, relPath, mimeType) {
  const { error } = await supabase.storage
    .from(config.storageBucket)
    .upload(relPath, buffer, { contentType: mimeType, upsert: false, cacheControl: '3600' });
  if (error) throw error;
  return relPath;
}

// Generate a short-lived signed URL for downloading a stored file (seconds).
async function signedDownloadUrl(relPath, expiresIn = 300) {
  const { data, error } = await supabase.storage
    .from(config.storageBucket)
    .createSignedUrl(relPath, expiresIn);
  if (error) throw error;
  return data.signedUrl;
}

// Download a stored file as a Node.js Buffer.
async function downloadFileBuffer(relPath) {
  const { data, error } = await supabase.storage
    .from(config.storageBucket)
    .download(relPath);
  if (error) throw error;
  return Buffer.from(await data.arrayBuffer());
}

// Delete a file from Supabase Storage.
async function deleteFile(relPath) {
  const { error } = await supabase.storage.from(config.storageBucket).remove([relPath]);
  if (error) throw error;
}

// Cleanup a multer temp file.
function removeTemp(file) {
  if (!file || !file.path) return;
  try { fs.unlinkSync(file.path); } catch (_) { /* already removed */ }
}

module.exports = {
  ensureBucket,
  relativePathFor,
  extOf,
  detectImage,
  uploadFile,
  signedDownloadUrl,
  downloadFileBuffer,
  deleteFile,
  removeTemp,
  EXT_BY_MIME,
};
