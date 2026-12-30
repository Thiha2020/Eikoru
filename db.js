const { createClient } = require('@supabase/supabase-js');
const bcrypt = require('bcryptjs');
const config = require('./config');

const supabase = createClient(config.supabaseUrl, config.supabaseServiceKey);

// ---------------------------------------------------------------------------
// Schema
// ---------------------------------------------------------------------------
// Run the SQL in SUPABASE_SCHEMA.sql in the Supabase SQL Editor before the
// first start. Supabase's REST client cannot run arbitrary CREATE TABLE
// statements, so the tables must exist already.

async function migrate() {
  console.log('Database tables are expected to exist already (created via Supabase SQL Editor).');
}

// ---------------------------------------------------------------------------
// Admin seeding
// ---------------------------------------------------------------------------

async function seedAdmin() {
  const { data: existing } = await supabase
    .from('users')
    .select('id')
    .eq('role', 'admin')
    .maybeSingle();
  if (existing) return;
  if (!config.adminUsername || !config.adminPassword) {
    throw new Error('No admin account exists. Set ADMIN_USERNAME and ADMIN_PASSWORD in .env for the first start.');
  }
  const hash = await bcrypt.hash(config.adminPassword, 12);
  const { error } = await supabase.from('users').insert({
    username: config.adminUsername,
    password_hash: hash,
    role: 'admin',
  });
  if (error) throw error;
  console.log(`Seeded admin account "${config.adminUsername}"`);
}

// ---------------------------------------------------------------------------
// Users
// ---------------------------------------------------------------------------

async function getUserByUsername(username) {
  const { data } = await supabase
    .from('users')
    .select('*')
    .ilike('username', username)
    .maybeSingle();
  return data;
}

async function getUserById(id) {
  const { data } = await supabase
    .from('users')
    .select('id, username, role, is_active')
    .eq('id', id)
    .maybeSingle();
  return data;
}

async function createUser(username, passwordHash, role = 'user') {
  const { data, error } = await supabase
    .from('users')
    .insert({ username, password_hash: passwordHash, role })
    .select()
    .single();
  if (error) throw error;
  return data;
}

async function updateUser(id, updates) {
  const { error } = await supabase.from('users').update(updates).eq('id', id);
  if (error) throw error;
}

async function deleteUser(id) {
  const { error } = await supabase.from('users').delete().eq('id', id);
  if (error) throw error;
}

async function listUsers() {
  const { data } = await supabase
    .from('users')
    .select('id, username, role, is_active, created_at')
    .order('id', { ascending: true });
  return data || [];
}

async function countActiveAdmins() {
  const { count } = await supabase
    .from('users')
    .select('*', { head: true, count: 'exact' })
    .eq('role', 'admin')
    .eq('is_active', 1);
  return count || 0;
}

// ---------------------------------------------------------------------------
// Files
// ---------------------------------------------------------------------------

function toFileRow(row) {
  return {
    id: row.id,
    code: row.code,
    year: row.code_year,
    number: row.code_number,
    title: row.title,
    note: row.note,
    original_name: row.original_name,
    storage_path: row.storage_path,
    mime_type: row.mime_type,
    size_bytes: row.size_bytes,
    uploaded_by: row.uploaded_by,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

async function findByCode(code) {
  const { data } = await supabase
    .from('files')
    .select('*')
    .eq('code', code)
    .maybeSingle();
  return data ? toFileRow(data) : null;
}

async function listFiles({ q, year, page, pageSize }) {
  let query = supabase.from('files').select('*', { count: 'exact' });
  if (q) {
    query = query.or(`code.ilike.%${q}%,title.ilike.%${q}%`);
  }
  if (year) {
    query = query.eq('code_year', Number(year));
  }
  const from = (page - 1) * pageSize;
  const to = from + pageSize - 1;
  query = query
    .order('code_year', { ascending: false })
    .order('code_number', { ascending: true })
    .range(from, to);

  const { data, error, count } = await query;
  if (error) throw error;
  return {
    items: (data || []).map(toFileRow),
    total: count || 0,
  };
}

async function createFile(fileData) {
  const { data, error } = await supabase
    .from('files')
    .insert(fileData)
    .select()
    .single();
  if (error) throw error;
  return toFileRow(data);
}

async function updateFile(id, updates) {
  const { data, error } = await supabase
    .from('files')
    .update({ ...updates, updated_at: new Date().toISOString() })
    .eq('id', id)
    .select()
    .single();
  if (error) throw error;
  return toFileRow(data);
}

async function deleteFileRow(id) {
  const { error } = await supabase.from('files').delete().eq('id', id);
  if (error) throw error;
}

async function getFileStoragePath(code) {
  const { data } = await supabase
    .from('files')
    .select('storage_path')
    .eq('code', code)
    .maybeSingle();
  return data ? data.storage_path : null;
}

// ---------------------------------------------------------------------------
// Sessions
// ---------------------------------------------------------------------------

async function getAllSessions() {
  const { data } = await supabase.from('sessions').select('sid, sess');
  return data || [];
}

async function deleteSession(sid) {
  await supabase.from('sessions').delete().eq('sid', sid);
}

// ---------------------------------------------------------------------------
// Transaction (best-effort; Supabase REST API has no multi-statement txn)
// ---------------------------------------------------------------------------

async function transaction(fn) {
  return await fn();
}

function isUniqueViolation(err) {
  return err && typeof err.message === 'string' && err.message.includes('duplicate key');
}

module.exports = {
  migrate,
  seedAdmin,
  getUserByUsername,
  getUserById,
  createUser,
  updateUser,
  deleteUser,
  listUsers,
  countActiveAdmins,
  findByCode,
  listFiles,
  createFile,
  updateFile,
  deleteFileRow,
  getFileStoragePath,
  getAllSessions,
  deleteSession,
  transaction,
  isUniqueViolation,
  // Backward-compat wrapper so routes can use db.listFiles(), db.findByCode(), etc.
  db: {
    findByCode,
    listFiles,
    createFile,
    updateFile,
    deleteFileRow,
    getFileStoragePath,
    getUserByUsername,
    getUserById,
    createUser,
    updateUser,
    deleteUser,
    listUsers,
    countActiveAdmins,
    getAllSessions,
    deleteSession,
    transaction,
    isUniqueViolation,
  },
};
