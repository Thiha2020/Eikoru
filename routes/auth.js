const express = require('express');
const bcrypt = require('bcryptjs');
const { db } = require('../db');
const { requireLogin } = require('../middleware/requireLogin');
const { loginByIp } = require('../middleware/rateLimits');

const router = express.Router();

// Used so a missing username takes about as long as a wrong password.
const DUMMY_HASH = bcrypt.hashSync('not-a-real-password', 12);

router.post('/login', loginByIp, async (req, res, next) => {
  try {
    const username = String(req.body?.username ?? '').trim();
    const password = String(req.body?.password ?? '');
    // bcrypt only uses the first 72 bytes; reject longer input rather than silently truncate.
    const tooLong = Buffer.byteLength(password) > 72;

    const user = username
      ? db.prepare('SELECT * FROM users WHERE username = ?').get(username)
      : undefined;

    const passwordOk = await bcrypt.compare(password, user ? user.password_hash : DUMMY_HASH);
    if (!user || !user.is_active || !passwordOk || tooLong) {
      return res.status(401).json({ error: 'Invalid username or password' });
    }

    // New session id on login prevents session fixation.
    req.session.regenerate((err) => {
      if (err) return next(err);
      req.session.userId = user.id;
      req.session.save((saveErr) => {
        if (saveErr) return next(saveErr);
        res.json({ username: user.username, role: user.role });
      });
    });
  } catch (err) {
    next(err);
  }
});

router.post('/logout', (req, res) => {
  req.session.destroy(() => {
    res.clearCookie('iv.sid');
    res.json({ ok: true });
  });
});

router.get('/me', requireLogin, (req, res) => {
  res.json({ username: req.user.username, role: req.user.role });
});

module.exports = router;
