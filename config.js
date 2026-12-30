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
  // Image files are stored in the Google Drive local mirror folder
  storageDir: process.env.STORAGE_DIR || 'I:\\Other computers\\License Photo\\TTP-PC',
  maxUploadBytes: 20 * 1024 * 1024,
  sessionTtlMs: 8 * 60 * 60 * 1000,
  driveSync: {
    enabled: process.env.DRIVE_SYNC_ENABLED === '1',
    source: process.env.DRIVE_SYNC_SOURCE || 'I:\\Other computers\\License Photo\\TTP-PC',
    intervalMs: Math.max(5000, Number(process.env.DRIVE_SYNC_INTERVAL_MS) || 30000),
    years: (process.env.DRIVE_SYNC_YEARS || '').split(',').map((s) => s.trim()).filter(Boolean),
  },
};
