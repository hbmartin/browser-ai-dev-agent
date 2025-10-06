const openOptions = document.getElementById('open-options');
const statusSection = document.getElementById('status');
const runsList = document.getElementById('runs');
const runsById = new Map();

openOptions.addEventListener('click', () => {
  chrome.runtime.openOptionsPage();
});

chrome.runtime.sendMessage({ type: 'GET_SETTINGS' }, (settings) => {
  if (chrome.runtime.lastError) {
    statusSection.innerHTML = `<p class="error">${chrome.runtime.lastError.message}</p>`;
    return;
  }
  const hasServer = Boolean(settings?.serverUrl);
  statusSection.innerHTML = hasServer
    ? `<p>Connected to <strong>${escapeHtml(settings.serverUrl)}</strong></p>`
    : '<p>Server not configured. Open Options to set URL and token.</p>';
});

const port = chrome.runtime.connect({ name: 'popup' });

port.onMessage.addListener((message) => {
  if (message?.type === 'RUN_STATE') {
    const run = message.payload;
    if (run?.id) {
      runsById.set(run.id, run);
      renderRuns();
    }
  }
});

function renderRuns() {
  const items = Array.from(runsById.values()).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  runsList.innerHTML = '';
  for (const run of items.slice(0, 10)) {
    const li = document.createElement('li');
    li.className = 'run';
    li.innerHTML = `
      <div class="run__status">${escapeHtml(run.status || 'unknown')}</div>
      <div class="run__summary">${escapeHtml(run.summary || 'Awaiting summary')}</div>
      <div class="run__meta">${run.iteration != null ? `Iterations: ${run.iteration}` : ''}</div>
    `;
    runsList.appendChild(li);
  }
}

function escapeHtml(input) {
  return String(input)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}
