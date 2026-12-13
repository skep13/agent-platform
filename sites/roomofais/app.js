// Optional public, sanitised metrics endpoint. Leave empty until deployed.
const endpoint = '';
const fields = ['cpu', 'memory', 'uptime', 'updated'];
const note = document.getElementById('status-note');
function clearMetrics(message) { fields.forEach(id => document.getElementById(id).textContent = '—'); note.textContent = message; }
function percent(value) { return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 100 ? `${value.toFixed(1)}%` : '—'; }
async function refresh() {
  try {
    const response = await fetch(endpoint, {cache:'no-store', credentials:'omit', signal:AbortSignal.timeout(8000)});
    if (!response.ok) throw new Error('HTTP error');
    const data = await response.json();
    const date = new Date(data.updatedAt);
    if (!Number.isFinite(date.getTime()) || Date.now() - date.getTime() > 120000 || date.getTime() > Date.now()+30000) throw new Error('Stale data');
    document.getElementById('cpu').textContent = percent(data.cpuPercent);
    document.getElementById('memory').textContent = percent(data.memoryPercent);
    document.getElementById('uptime').textContent = percent(data.uptime30dPercent);
    document.getElementById('updated').textContent = date.toLocaleString('en-GB');
    note.textContent = 'Public telemetry received.';
  } catch { clearMetrics('Live telemetry unavailable or stale.'); }
}
if (endpoint) { refresh(); setInterval(refresh, 30000); }
