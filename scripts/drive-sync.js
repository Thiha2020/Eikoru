// CLI for the Google Drive sync in lib/driveSync.js. Settings come from
// DRIVE_SYNC_* env vars (see .env.example / config.js).
//   node scripts/drive-sync.js           poll forever (default, 30s)
//   node scripts/drive-sync.js --once    single pass, then exit
const { migrate } = require('../db');
const storage = require('../lib/storage');
const driveSync = require('../lib/driveSync');

async function main() {
  migrate();
  storage.ensureDirs();
  if (process.argv.includes('--once')) {
    await driveSync.syncOnce();
    return;
  }
  driveSync.start();
  const stop = () => { driveSync.stop(); process.exit(0); };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}

main().catch((err) => { console.error(err); process.exit(1); });
