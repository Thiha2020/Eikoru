const rateLimit = require('express-rate-limit');

const lookupMessage = { error: 'Too many attempts. Please wait a minute and try again.' };

// Per IP, applied before login so unauthenticated guessing is also limited.
const lookupByIp = rateLimit({
  windowMs: 60 * 1000,
  limit: 10,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: lookupMessage,
});

// Per logged-in user, applied after requireLogin.
const lookupByUser = rateLimit({
  windowMs: 60 * 1000,
  limit: 10,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: lookupMessage,
  keyGenerator: (req) => `user:${req.user.id}`,
});

const loginByIp = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { error: 'Too many login attempts. Please try again later.' },
});

module.exports = { lookupByIp, lookupByUser, loginByIp };
