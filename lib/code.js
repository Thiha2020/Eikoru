// Code format: <number>-<year>, e.g. 1-2026. Number 1..999999, year 1900..2099.
const CODE_RE = /^([1-9]\d{0,5})-((?:19|20)\d{2})$/;

function parseCode(raw) {
  if (typeof raw !== 'string' && typeof raw !== 'number') return null;
  const code = String(raw).replace(/\s+/g, '').replace(/^0+(?=\d)/, '');
  const m = CODE_RE.exec(code);
  if (!m) return null;
  return { code, number: Number(m[1]), year: Number(m[2]) };
}

module.exports = { parseCode };
