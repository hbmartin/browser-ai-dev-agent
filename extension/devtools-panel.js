const runListEl = document.getElementById('run-list');
const runTitleEl = document.getElementById('run-title');
const runMetaEl = document.getElementById('run-meta');
const runSummaryEl = document.getElementById('run-summary');
const runLogsEl = document.getElementById('run-logs');
const runDiffsEl = document.getElementById('run-diffs');

const runsById = new Map();
let selectedRunId = null;

const port = chrome.runtime.connect({ name: 'devtools' });

port.onMessage.addListener((message) => {
  if (message?.type === 'RUN_STATE') {
    const run = message.payload;
    if (!run?.id) return;
    runsById.set(run.id, run);
    if (!selectedRunId) {
      selectedRunId = run.id;
    }
    renderRuns();
    if (selectedRunId === run.id) {
      renderDetails(run);
    }
  }
});

function renderRuns() {
  const runs = Array.from(runsById.values()).sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  runListEl.innerHTML = '';
  for (const run of runs) {
    const li = document.createElement('li');
    li.className = `run-item${run.id === selectedRunId ? ' active' : ''}`;
    li.dataset.runId = run.id;
    li.innerHTML = `
      <div><strong>${escapeHtml(run.status || 'unknown')}</strong></div>
      <div>${escapeHtml(run.prompt?.slice(0, 80) || '')}</div>
      <div class="meta">Iteration ${run.iteration ?? 0}</div>
    `;
    li.addEventListener('click', () => {
      selectedRunId = run.id;
      renderRuns();
      renderDetails(runsById.get(run.id));
    });
    runListEl.appendChild(li);
  }
}

function renderDetails(run) {
  if (!run) {
    runTitleEl.textContent = 'Select a run';
    runMetaEl.textContent = '';
    runSummaryEl.textContent = 'No run selected.';
    runLogsEl.textContent = '';
    runDiffsEl.innerHTML = '';
    return;
  }
  runTitleEl.textContent = `Run ${run.id.slice(0, 8)}…`;
  runMetaEl.textContent = `${escapeHtml(run.status || 'unknown')} • iterations ${run.iteration ?? 0}`;
  runSummaryEl.textContent = run.summary || 'Pending summary';
  runLogsEl.textContent = (run.buildLogTail || []).join('\n');
  runDiffsEl.innerHTML = '';
  for (const patch of run.patches || []) {
    const block = document.createElement('div');
    block.className = 'diff-block';
    block.innerHTML = `<h4>${escapeHtml(patch.file || 'unknown')}</h4><pre>${escapeHtml(patch.diff || '')}</pre>`;
    runDiffsEl.appendChild(block);
  }
}

function escapeHtml(value) {
  return String(value || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}
