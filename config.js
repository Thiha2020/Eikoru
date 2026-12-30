require('dotenv').config();

function requireEnv(name) {
  const value = process.env[name];
  if (!value) throw new Error(`Missing required environment variable: ${name}`);
  return value;
}

module.exports = {
  port: Number(process.env.PORT) || 3100,
  isProd: process.env.NODE_ENV === 'production',
  sessionSecret: requireEnv('SESSION_SECRET'),
  adminUsername: process.env.ADMIN_USERNAME || '',
  adminPassword: process.env.ADMIN_PASSWORD || '',
  supabaseUrl: requireEnv('SUPABASE_URL'),
  supabaseServiceKey: requireEnv('SUPABASE_SERVICE_KEY'),
  // Google Drive primary storage
  googleServiceAccountJson: process.env.GOOGLE_SERVICE_ACCOUNT_JSON || '',
  googleDriveRootFolderId: process.env.GOOGLE_DRIVE_ROOT_FOLDER_ID || '',
  cacheMaxMb: Number(process.env.CACHE_MAX_MB) || 1000,
  maxUploadBytes: 20 * 1024 * 1024,
  sessionTtlMs: 8 * 60 * 60 * 1000,
  driveSync: {
    enabled: process.env.DRIVE_SYNC_ENABLED === '1',
    years: (process.env.DRIVE_SYNC_YEARS || '').split(',').map((s) => s.trim()).filter(Boolean),
    intervalMs: Math.max(5000, Number(process.env.DRIVE_SYNC_INTERVAL_MS) || 30000),
  },
};
