// One-time migration: upload existing files from data/uploads/ to Google Drive,
// update their DB records with fileId and md5Checksum, and verify checksum.
//
// Safe to re-run: skips files already in Drive (by code), does not delete
// local files. Prints a summary (uploaded, skipped, failed).
//
// Usage:
//   GOOGLE_SERVICE_ACCOUNT_JSON=<path-or-json> \
//   GOOGLE_DRIVE_ROOT_FOLDER_ID=<folder-id> \
//   SUPABASE_URL=<url> SUPABASE_SERVICE_KEY=<key> \
//   node scripts/migrate-to-drive.js

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { google } = require('googleapis');
const { createClient } = require('@supabase/supabase-js');
require('dotenv').config();

const LOCAL_UPLOADS_DIR = path.join(__dirname, '..', 'data', 'uploads');
const RESUMABLE_THRESHOLD = 5 * 1024 * 1024; // 5 MB

let drive = null;
let supabase = null;
let rootFolderId = null;

let stats = { uploaded: 0, skipped: 0, failed: 0, total: 0 };

function md5OfBuffer(buffer) {
  return crypto.createHash('md5').update(buffer).digest('hex');
}

function initDrive() {
  if (drive) return drive;
  const saJson = process.env.GOOGLE_SERVICE_ACCOUNT_JSON;
  if (!saJson) throw new Error('GOOGLE_SERVICE_ACCOUNT_JSON is required');
  let credentials;
  try {
    credentials = fs.existsSync(saJson)
      ? JSON.parse(fs.readFileSync(saJson, 'utf8'))
      : JSON.parse(saJson);
  } catch (err) {
    throw new Error('Invalid GOOGLE_SERVICE_ACCOUNT_JSON: ' + err.message);
  }
  rootFolderId = process.env.GOOGLE_DRIVE_ROOT_FOLDER_ID;
  if (!rootFolderId) throw new Error('GOOGLE_DRIVE_ROOT_FOLDER_ID is required');
  const auth = new google.auth.JWT({
    email: credentials.client_email,
    key: credentials.private_key,
    scopes: ['https://www.googleapis.com/auth/drive.file'],
  });
  drive = google.drive({ version: 'v3', auth });
  return drive;
}

async function withRetry(fn, maxRetries = 5) {
  let lastErr;
  for (let i = 0; i < maxRetries; i++) {
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      const status = err?.code || err?.response?.status;
      if ((status === 429 || (status >= 500 && status < 600)) && i < maxRetries - 1) {
        const delayMs = Math.min(1000 * Math.pow(2, i), 30000);
        console.log(`  retry ${label}: attempt ${i + 1} failed (${status}), retrying in ${delayMs}ms`);
        await new Promise((r) => setTimeout(r, delayMs));
        continue;
      }
      throw err;
    }
  }
  throw lastErr;
}

let label = 'migrate';

async function findFolderByName(parentId, name) {
  const drv = initDrive();
  const r = await withRetry(async () => {
    const resp = await drv.files.list({
      q: `mimeType = 'application/vnd.google-apps.folder' and '${parentId}' in parents and name = '${name}' and trashed = false`,
      fields: 'files(id, name)',
      pageSize: 10,
      supportsAllDrives: true,
    });
    return resp.data.files || [];
  }, `${label}: list folder ${name}`);
  return r[0] || null;
}

async function createFolder(parentId, name) {
  const drv = initDrive();
  const r = await withRetry(async () => {
    const resp = await drv.files.create({
      requestBody: { name, mimeType: 'application/vnd.google-apps.folder', parents: [parentId] },
      fields: 'id, name',
      supportsAllDrives: true,
    });
    return resp.data;
  }, `${label}: create folder ${name}`);
  return r;
}

async function ensureYearFolder(year) {
  let folder = await findFolderByName(rootFolderId, String(year));
  if (!folder) folder = await createFolder(rootFolderId, String(year));
  return folder.id;
}

async function findFileByNameInFolder(folderId, name) {
  const drv = initDrive();
  const r = await withRetry(async () => {
    const resp = await drv.files.list({
      q: `'${folderId}' in parents and name = '${name}' and trashed = false`,
      fields: 'files(id, md5Checksum, size)',
      pageSize: 10,
      supportsAllDrives: true,
    });
    return resp.data.files || [];
  }, `${label}: list ${name}`);
  return r[0] || null;
}

async function uploadToDrive(folderId, fileName, buffer, mimeType, expectedMd5) {
  const drv = initDrive();
  const r = await withRetry(async () => {
    const resp = await drv.files.create({
      requestBody: { name: fileName, parents: [folderId] },
      media: { mimeType, body: buffer },
      fields: 'id, md5Checksum, size',
      supportsAllDrives: true,
    });
    return resp.data;
  }, `${label}: upload ${fileName}`);
  return r;
}

async function main() {
  console.log('=== Image Vault: Migrate to Google Drive ===\n');

  // Validate env
  if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_KEY) {
    console.error('ERROR: SUPABASE_URL and SUPABASE_SERVICE_KEY are required');
    process.exit(1);
  }

  supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_KEY);

  // Check local uploads dir
  if (!fs.existsSync(LOCAL_UPLOADS_DIR)) {
    console.log(`No local uploads directory at ${LOCAL_UPLOADS_DIR}. Nothing to migrate.`);
    console.log('\n=== Migration complete ===');
    console.log(`Uploaded: ${stats.uploaded}, Skipped: ${stats.skipped}, Failed: ${stats.failed}`);
    return;
  }

  const years = fs.readdirSync(LOCAL_UPLOADS_DIR, { withFileTypes: true })
    .filter((e) => e.isDirectory() && /^(19|20)\d{2}$/.test(e.name))
    .map((e) => e.name)
    .sort();

  console.log(`Found ${years.length} year folder(s) in local uploads.\n`);

  for (const year of years) {
    const yearDir = path.join(LOCAL_UPLOADS_DIR, year);
    const files = fs.readdirSync(yearDir).sort();
    console.log(`Year ${year}: ${files.length} file(s)`);

    const folderId = await ensureYearFolder(year);

    for (const fileName of files) {
      const filePath = path.join(yearDir, fileName);
      if (!fs.statSync(filePath).isFile()) continue;

      stats.total++;

      const parsed = (() => {
        try {
          const CODE_RE = /^([1-9]\d{0,5})-((?:19|20)\d{2})$/;
          const name = path.parse(fileName).name.replace(/\s+/g, '').replace(/^0+(?=\d)/, '');
          const m = CODE_RE.exec(name);
          if (!m) return null;
          return { code: name, number: Number(m[1]), year: Number(m[2]) };
        } catch (_) { return null; }
      })();

      if (!parsed) {
        console.log(`  SKIP ${fileName}: invalid name`);
        stats.skipped++;
        continue;
      }
      if (parsed.year !== Number(year)) {
        console.log(`  SKIP ${fileName}: year mismatch`);
        stats.skipped++;
        continue;
      }
      const ext = path.extname(fileName).toLowerCase();
      if (!['.jpg', '.jpeg', '.png', '.webp'].has(ext)) {
        console.log(`  SKIP ${fileName}: not an image`);
        stats.skipped++;
        continue;
      }

      // Check if already in DB
      const { data: existing } = await supabase
        .from('files')
        .select('id, code, file_id')
        .eq('code', parsed.code)
        .maybeSingle();
      if (existing && existing.file_id) {
        console.log(`  SKIP ${parsed.code}: already in Drive (fileId=${existing.file_id})`);
        stats.skipped++;
        continue;
      }

      // Read and upload
      let buffer;
      try {
        buffer = fs.readFileSync(filePath);
      } catch (err) {
        console.log(`  FAIL ${fileName}: cannot read (${err.message})`);
        stats.failed++;
        continue;
      }

      const mimeMap = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp' };
      const mime = mimeMap[ext.slice(1)] || 'application/octet-stream';
      const localMd5 = md5OfBuffer(buffer);

      try {
        const uploaded = await uploadToDrive(folderId, `${parsed.code}${ext}`, buffer, mime, localMd5);

        // Verify checksum
        const meta = await withRetry(async () => {
          const resp = await drive.files.get({
            fileId: uploaded.id,
            fields: 'id, md5Checksum, size',
            supportsAllDrives: true,
          });
          return resp.data;
        }, `${label}: verify ${parsed.code}`);

        if (meta.md5Checksum !== localMd5) {
          console.log(`  FAIL ${parsed.code}: MD5 mismatch (local=${localMd5}, drive=${meta.md5Checksum})`);
          await withRetry(async () => {
            await drive.files.delete({ fileId: uploaded.id, supportsAllDrives: true });
          }, `${label}: delete mismatched ${parsed.code}`);
          stats.failed++;
          continue;
        }

        // Update DB record
        if (existing) {
          await supabase
            .from('files')
            .update({
              file_id: uploaded.id,
              md5_checksum: meta.md5Checksum,
              storage_path: `${year}/${fileName}`,
              size_bytes: Number(meta.size),
              updated_at: new Date().toISOString(),
            })
            .eq('id', existing.id);
        } else {
          await supabase.from('files').insert({
            code: parsed.code,
            code_number: parsed.number,
            code_year: parsed.year,
            title: null,
            note: null,
            original_name: fileName,
            file_id: uploaded.id,
            md5_checksum: meta.md5Checksum,
            storage_path: `${year}/${fileName}`,
            mime_type: mime,
            size_bytes: Number(meta.size),
            uploaded_by: null,
            created_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
          });
        }

        console.log(`  OK ${parsed.code} -> fileId=${uploaded.id}`);
        stats.uploaded++;
      } catch (err) {
        console.log(`  FAIL ${parsed.code}: ${err.message}`);
        stats.failed++;
      }
    }
    console.log(''); // blank line between years
  }

  console.log('=== Migration complete ===');
  console.log(`Total: ${stats.total}, Uploaded: ${stats.uploaded}, Skipped: ${stats.skipped}, Failed: ${stats.failed}`);
  console.log('\nLocal files in data/uploads/ are NOT deleted. Back up your database separately.');
}

main().catch((err) => {
  console.error('Migration failed:', err);
  process.exit(1);
});
