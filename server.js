const path = require('path');
const express = require('express');
const helmet = require('helmet');
const session = require('express-session');
const multer = require('multer');
const config = require('./config');
const db = require('./db');
const storage = require('./lib/storage');
const driveSync = require('./lib/driveSync');
const { SqliteSessionStore } = require('./lib/sessionStore');
const { getActiveUser } = require('./middleware/requireLogin');

(async () => {
  await db.migrate();
  await storage.ensureDirs();
  await db.seedAdmin();
  if (config.driveSync.enabled) driveSync.start();
})().catch((err) => {
  console.error('Startup failed:', err);
  process.exit(1);
});

const app = express();
const publicDir = path.join(__dirname, 'public');

app.disable('x-powered-by');
app.set('trust proxy', 1); // Render sits behind a proxy; see real client IPs for rate limiting
app.use(helmet());
app.use(express.json({ limit: '10kb' }));
app.use(express.urlencoded({ extended: false, limit: '10kb' }));

app.use(session({
  store: new SqliteSessionStore(),
  name: 'iv.sid',
  secret: config.sessionSecret,
  resave: false,
  saveUninitialized: false,
  cookie: {
    httpOnly: true,
    sameSite: 'lax',
    secure: config.isProd,
    maxAge: config.sessionTtlMs,
  },
}));

app.get('/health', (req, res) => res.json({ ok: true }));

// API
app.use('/api', require('./routes/auth'));
app.use('/api/files', require('./routes/files'));
app.use('/api/admin', require('./routes/admin'));
app.use('/api', (req, res) => res.status(404).json({ error: 'Not found' }));

// Static assets only. HTML pages are served by the routes below so they can be guarded.
app.get('/app.css', (req, res) => res.sendFile(path.join(publicDir, 'app.css')));
app.use('/js', express.static(path.join(publicDir, 'js'), { index: false }));

// Pages
app.get('/login', async (req, res) => {
  const user = await getActiveUser(req);
  if (user) return res.redirect(user.role === 'admin' ? '/admin' : '/');
  res.sendFile(path.join(publicDir, 'login.html'));
});

app.get('/', async (req, res) => {
  const user = await getActiveUser(req);
  if (!user) return res.redirect('/login');
  if (user.role === 'admin') return res.redirect('/admin');
  res.sendFile(path.join(publicDir, 'index.html'));
});

app.get('/admin', async (req, res) => {
  const user = await getActiveUser(req);
  if (!user) return res.redirect('/login');
  if (user.role !== 'admin') return res.redirect('/');
  res.sendFile(path.join(publicDir, 'admin.html'));
});

app.use((req, res) => res.status(404).send('Not found'));

// Errors
app.use((err, req, res, next) => {
  if (err instanceof multer.MulterError) {
    const status = err.code === 'LIMIT_FILE_SIZE' ? 413 : 400;
    const message = status === 413 ? 'File is too large (max 20 MB)' : 'Upload failed';
    return res.status(status).json({ error: message });
  }
  if (err.type === 'entity.parse.failed' || err.type === 'entity.too.large') {
    return res.status(400).json({ error: 'Bad request body' });
  }
  console.error(err);
  res.status(500).json({ error: 'Something went wrong' });
});

app.listen(config.port, '0.0.0.0', () => {
  console.log(`Image Vault running at http://0.0.0.0:${config.port}`);
});
