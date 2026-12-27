// Session store on node:sqlite. Replaces express-session's MemoryStore.
const session = require('express-session');
const { db } = require('../db');
const config = require('../config');

function expiryOf(sess) {
  if (sess.cookie && sess.cookie.expires) return new Date(sess.cookie.expires).getTime();
  return Date.now() + config.sessionTtlMs;
}

class SqliteSessionStore extends session.Store {
  constructor() {
    super();
    const sweep = setInterval(() => {
      db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(Date.now());
    }, 10 * 60 * 1000);
    sweep.unref();
  }

  get(sid, cb) {
    try {
      const row = db.prepare('SELECT sess, expires_at FROM sessions WHERE sid = ?').get(sid);
      if (!row) return cb(null, null);
      if (row.expires_at < Date.now()) {
        this.destroy(sid, () => cb(null, null));
        return;
      }
      cb(null, JSON.parse(row.sess));
    } catch (err) {
      cb(err);
    }
  }

  set(sid, sess, cb) {
    try {
      db.prepare(`
        INSERT INTO sessions (sid, sess, expires_at) VALUES (?, ?, ?)
        ON CONFLICT(sid) DO UPDATE SET sess = excluded.sess, expires_at = excluded.expires_at
      `).run(sid, JSON.stringify(sess), expiryOf(sess));
      if (cb) cb(null);
    } catch (err) {
      if (cb) cb(err);
    }
  }

  destroy(sid, cb) {
    try {
      db.prepare('DELETE FROM sessions WHERE sid = ?').run(sid);
      if (cb) cb(null);
    } catch (err) {
      if (cb) cb(err);
    }
  }

  touch(sid, sess, cb) {
    this.set(sid, sess, cb);
  }
}

module.exports = { SqliteSessionStore };
