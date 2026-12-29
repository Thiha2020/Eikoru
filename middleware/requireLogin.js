const { getUserById } = require('../db');

// Returns the logged-in, active user for this request, or null.
// Checked against the database on every request, so deactivated users lose access immediately.
async function getActiveUser(req) {
  const id = req.session && req.session.userId;
  if (!id) return null;
  const user = await getUserById(id);
  return user && user.is_active ? user : null;
}

async function requireLogin(req, res, next) {
  const user = await getActiveUser(req);
  if (!user) {
    return req.session.destroy(() => res.status(401).json({ error: 'Please log in' }));
  }
  req.user = user;
  next();
}

module.exports = { requireLogin, getActiveUser };
