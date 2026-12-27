require('dotenv').config();
const path = require('path');

const ROOT = __dirname;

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
  dbPath: path.join(ROOT, 'data', 'app.db'),
  storageDir: path.join(ROOT, 'data', 'uploads'),
  tempDir: path.join(ROOT, 'data', 'tmp'),
  maxUploadBytes: 20 * 1024 * 1024,
  sessionTtlMs: 8 * 60 * 60 * 1000,
};
