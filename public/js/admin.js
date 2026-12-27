const $ = (selector) => document.querySelector(selector);
const PAGE_SIZE_NOTE = 'Page';
const state = { page: 1, q: '', year: '' };

document.getElementById('logout').addEventListener('click', logout);

// ---------- Tabs ----------

document.querySelectorAll('[data-tab]').forEach((button) => {
  button.addEventListener('click', () => showTab(button.dataset.tab));
});

function showTab(name) {
  document.querySelectorAll('[data-tab]').forEach((b) => b.classList.toggle('active', b.dataset.tab === name));
  document.querySelectorAll('[data-panel]').forEach((p) => { p.hidden = p.dataset.panel !== name; });
  if (name === 'users') loadUsers();
}

// ---------- Files ----------

async function loadFiles() {
  const params = new URLSearchParams({ page: state.page, q: state.q, year: state.year });
  const data = await api(`/api/admin/files?${params}`);
  const body = $('#files-body');

    body.innerHTML = data.items.length
    ? data.items.map((f) => `
        <tr>
          <td><input type="checkbox" class="pick" value="${escapeHtml(f.code)}"></td>
          <td>${escapeHtml(f.code)}</td>
          <td>${escapeHtml(f.title || '')}</td>
          <td>${formatBytes(f.size_bytes)}</td>
          <td>${escapeHtml(f.updated_at)}</td>
          <td class="actions">
            <button data-action="download" data-code="${escapeHtml(f.code)}">Download</button>
            <button data-action="edit" data-code="${escapeHtml(f.code)}">Edit</button>
            <button data-action="delete" data-code="${escapeHtml(f.code)}" class="danger">Delete</button>
          </td>
        </tr>`).join('')
    : '<tr><td colspan="6">No files found</td></tr>';

  $('#page-info').textContent = `${PAGE_SIZE_NOTE} ${data.page} of ${data.pages} (${data.total} files)`;
  $('#prev').disabled = data.page <= 1;
  $('#next').disabled = data.page >= data.pages;
}

$('#file-search').addEventListener('submit', (event) => {
  event.preventDefault();
  state.q = $('#search-q').value.trim();
  state.year = $('#search-year').value.trim();
  state.page = 1;
  loadFiles().catch(alertError);
});

$('#prev').addEventListener('click', () => { state.page -= 1; loadFiles().catch(alertError); });
$('#next').addEventListener('click', () => { state.page += 1; loadFiles().catch(alertError); });

$('#files-body').addEventListener('click', async (event) => {
  const button = event.target.closest('button[data-action]');
  if (!button) return;
  const code = button.dataset.code;
  try {
    if (button.dataset.action === 'download') {
      location.href = `/api/admin/files/${encodeURIComponent(code)}/download`;
    } else if (button.dataset.action === 'edit') {
      await openEdit(code);
    } else if (button.dataset.action === 'delete') {
      if (!confirm(`Delete ${code}? This removes the file permanently.`)) return;
      await api(`/api/admin/files/${encodeURIComponent(code)}`, { method: 'DELETE' });
      loadFiles();
    }
  } catch (err) {
    alertError(err);
  }
});

$('#upload-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const errorLine = $('#upload-error');
  errorLine.textContent = '';
  try {
    await api('/api/admin/files', { method: 'POST', formData: new FormData(event.target) });
    event.target.reset();
    loadFiles();
  } catch (err) {
    errorLine.textContent = err.message;
  }
});

// ---------- Edit dialog ----------

const editDialog = $('#edit-dialog');
const editForm = $('#edit-form');

async function openEdit(code) {
  const file = await api(`/api/admin/files/${encodeURIComponent(code)}`);
  editForm.dataset.code = file.code;
  $('#edit-code').value = file.code;
  $('#edit-title').value = file.title || '';
  $('#edit-note').value = file.note || '';
  $('#edit-file').value = '';
  $('#edit-error').textContent = '';
  editDialog.showModal();
}

$('#edit-cancel').addEventListener('click', () => editDialog.close());

editForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const oldCode = editForm.dataset.code;
  const newCode = $('#edit-code').value.trim();
  const errorLine = $('#edit-error');
  errorLine.textContent = '';
  try {
    const fd = new FormData();
    fd.append('title', $('#edit-title').value);
    fd.append('note', $('#edit-note').value);
    const newFile = $('#edit-file').files[0];
    if (newFile) fd.append('file', newFile);

    await api(`/api/admin/files/${encodeURIComponent(oldCode)}`, { method: 'PUT', formData: fd });
    if (newCode && newCode !== oldCode) {
      await api(`/api/admin/files/${encodeURIComponent(oldCode)}/code`, {
        method: 'PATCH',
        body: { code: newCode },
      });
    }
    editDialog.close();
    loadFiles();
  } catch (err) {
    errorLine.textContent = err.message;
  }
});

// ---------- Users ----------

async function loadUsers() {
  const users = await api('/api/admin/users');
  $('#users-body').innerHTML = users.map((u) => `
    <tr>
      <td>${escapeHtml(u.username)}</td>
      <td>${escapeHtml(u.role)}</td>
      <td>${u.is_active ? 'yes' : 'no'}</td>
      <td>${escapeHtml(u.created_at)}</td>
      <td class="actions">
        <button data-user-action="password" data-id="${u.id}">Reset password</button>
        <button data-user-action="toggle" data-id="${u.id}" data-active="${u.is_active ? 1 : 0}">
          ${u.is_active ? 'Deactivate' : 'Activate'}
        </button>
        <button data-user-action="delete" data-id="${u.id}" class="danger">Delete</button>
      </td>
    </tr>`).join('');
}

$('#users-body').addEventListener('click', async (event) => {
  const button = event.target.closest('button[data-user-action]');
  if (!button) return;
  const id = button.dataset.id;
  const errorLine = $('#users-error');
  errorLine.textContent = '';
  try {
    if (button.dataset.userAction === 'password') {
      const password = prompt('New password (8+ characters):');
      if (!password) return;
      await api(`/api/admin/users/${id}`, { method: 'PATCH', body: { password } });
    } else if (button.dataset.userAction === 'toggle') {
      const nowActive = button.dataset.active === '1';
      await api(`/api/admin/users/${id}`, { method: 'PATCH', body: { is_active: !nowActive } });
    } else if (button.dataset.userAction === 'delete') {
      if (!confirm('Delete this user permanently?')) return;
      await api(`/api/admin/users/${id}`, { method: 'DELETE' });
    }
    loadUsers();
  } catch (err) {
    errorLine.textContent = err.message;
  }
});

$('#user-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const errorLine = $('#users-error');
  errorLine.textContent = '';
  try {
    await api('/api/admin/users', {
      method: 'POST',
      body: {
        username: event.target.elements.username.value,
        password: event.target.elements.password.value,
      },
    });
    event.target.reset();
    loadUsers();
  } catch (err) {
    errorLine.textContent = err.message;
  }
});

function alertError(err) {
  alert(err.message);
}

$('#select-all').addEventListener('change', (event) => {
  document.querySelectorAll('.pick').forEach((box) => { box.checked = event.target.checked; });
});

$('#delete-selected').addEventListener('click', async () => {
  const codes = Array.from(document.querySelectorAll('.pick:checked')).map((box) => box.value);
  if (codes.length === 0) {
    alert('Select at least one file');
    return;
  }
  if (!confirm(`Delete ${codes.length} file(s)? This cannot be undone.`)) return;

  let deleted = 0;
  try {
    // Send in batches of 500, the server's limit per request.
    for (let i = 0; i < codes.length; i += 500) {
      const result = await api('/api/admin/files/delete-many', {
        method: 'POST',
        body: { codes: codes.slice(i, i + 500) },
      });
      deleted += result.deleted;
    }
    alert(`Deleted ${deleted} file(s).`);
  } catch (err) {
    alertError(err);
  } finally {
    $('#select-all').checked = false;
    loadFiles().catch(alertError);
  }
});

// ---------- Drive sync ----------

function renderDriveSync(data) {
  const years = data.years && data.years.length ? data.years.join(', ') : 'all';
  const lastRun = data.lastRunAt ? new Date(data.lastRunAt).toLocaleString() : 'never';
  $('#drive-status').textContent =
    `${data.running ? 'Running' : 'Stopped'}${data.syncing ? ' (syncing…)' : ''}` +
    ` · Source: ${data.source} · Years: ${years} · Last run: ${lastRun} · Added last run: ${data.lastAdded}` +
    (data.lastError ? ` · Last error: ${data.lastError}` : '');
  $('#drive-toggle').textContent = data.running ? 'Stop' : 'Start';
  $('#drive-sync-now').disabled = data.syncing;
  $('#drive-logs').textContent = data.logs && data.logs.length
    ? data.logs.map((l) => `${new Date(l.time).toLocaleTimeString()} ${l.msg}`).join('\n')
    : 'No sync activity yet.';
}

async function loadDriveSync() {
  renderDriveSync(await api('/api/admin/drive-sync'));
}

$('#drive-sync-now').addEventListener('click', async () => {
  const errorLine = $('#drive-error');
  errorLine.textContent = '';
  try {
    renderDriveSync(await api('/api/admin/drive-sync/sync-now', { method: 'POST' }));
    loadFiles().catch(alertError);
    loadUnregistered().catch(alertError);
  } catch (err) {
    errorLine.textContent = err.message;
    loadDriveSync().catch(() => {});
  }
});

$('#drive-toggle').addEventListener('click', async () => {
  const errorLine = $('#drive-error');
  errorLine.textContent = '';
  try {
    const action = $('#drive-toggle').textContent === 'Stop' ? 'stop' : 'start';
    renderDriveSync(await api(`/api/admin/drive-sync/${action}`, { method: 'POST' }));
  } catch (err) {
    errorLine.textContent = err.message;
  }
});

loadDriveSync().catch(alertError);
setInterval(() => { loadDriveSync().catch(() => {}); }, 5000);

// ---------- Unregistered files ----------

async function loadUnregistered() {
  const data = await api('/api/admin/unregistered-files');
  $('#unregistered-body').innerHTML = data.items.length
    ? data.items.map((f) => `
        <tr>
          <td>${escapeHtml(f.relPath)}</td>
          <td>${formatBytes(f.size_bytes)}</td>
          <td>${escapeHtml(f.reason)}</td>
          <td>${escapeHtml(f.suggestedName || '-')}</td>
          <td class="actions">
            <button data-unreg-action="fix" data-rel="${escapeHtml(f.relPath)}" ${f.canFix ? '' : 'disabled'}>Fix</button>
            <button data-unreg-action="delete" data-rel="${escapeHtml(f.relPath)}" class="danger">Delete</button>
          </td>
        </tr>`).join('')
    : '<tr><td colspan="5">No unregistered files found</td></tr>';
}

$('#unregistered-refresh').addEventListener('click', () => { loadUnregistered().catch(alertError); });

$('#unregistered-body').addEventListener('click', async (event) => {
  const button = event.target.closest('button[data-unreg-action]');
  if (!button) return;
  const relPath = button.dataset.rel;
  const errorLine = $('#unregistered-error');
  errorLine.textContent = '';
  try {
    if (button.dataset.unregAction === 'fix') {
      const result = await api('/api/admin/unregistered-files/fix', { method: 'POST', body: { relPath } });
      errorLine.textContent = `Fixed: registered as ${result.code}`;
    } else if (button.dataset.unregAction === 'delete') {
      if (!confirm(`Delete stray file ${relPath}? This cannot be undone.`)) return;
      await api('/api/admin/unregistered-files', { method: 'DELETE', body: { relPath } });
    }
    await loadUnregistered();
    loadFiles().catch(alertError);
  } catch (err) {
    errorLine.textContent = err.message;
  }
});

loadUnregistered().catch(alertError);

loadFiles().catch(alertError);
