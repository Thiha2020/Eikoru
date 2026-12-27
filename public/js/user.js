const lookupForm = document.getElementById('lookup-form');
const codeInput = document.getElementById('code');
const statusLine = document.getElementById('status');

document.getElementById('logout').addEventListener('click', logout);

function filenameFromHeader(header, fallback) {
  const match = header && /filename="([^"]+)"/.exec(header);
  return match ? match[1] : fallback;
}

lookupForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const code = codeInput.value.trim();
  if (!code) return;
  statusLine.textContent = 'Looking up…';

  try {
    const res = await fetch(`/api/files/${encodeURIComponent(code)}/download`, {
      credentials: 'same-origin',
    });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      throw new Error(data.error || 'Lookup failed');
    }

    const blob = await res.blob();
    const filename = filenameFromHeader(res.headers.get('Content-Disposition'), `${code}.jpg`);
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);

    statusLine.textContent = `File found: ${filename}, ${formatBytes(blob.size)}`;
  } catch (err) {
    statusLine.textContent = err.message;
  }
});
