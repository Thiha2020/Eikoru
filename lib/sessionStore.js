// Session store backed by express-session's built-in MemoryStore.
// Sessions live in server memory and are lost when the service restarts.
// This is acceptable for a single-instance free-tier deployment.
const session = require('express-session');

class SqliteSessionStore extends session.MemoryStore {
  constructor() {
    super();
    // Sweep expired sessions every 10 minutes (MemoryStore does not do this automatically).
    const sweep = setInterval(() => {
      const now = Date.now();
      const cache = this.cache || {};
      for (const sid of Object.keys(cache)) {
        const sess = cache[sid];
        try {
          const expires = sess.cookie && sess.cookie.expires ? new Date(sess.cookie.expires).getTime() : 0;
          if (expires < now) this.destroy(sid, () => {});
        } catch (_) { /* ignore */ }
      }
    }, 10 * 60 * 1000);
    sweep.unref();
  }
}

module.exports = { SqliteSessionStore };
