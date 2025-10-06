const form = document.getElementById('options-form');
const statusEl = document.getElementById('status');

chrome.runtime.sendMessage({ type: 'GET_SETTINGS' }, (settings) => {
  if (chrome.runtime.lastError) {
    statusEl.textContent = chrome.runtime.lastError.message;
    return;
  }
  form.serverUrl.value = settings.serverUrl || '';
  form.token.value = settings.token || '';
  form.projectId.value = settings.projectId || '';
  form.includeScreenshots.checked = settings.includeScreenshots !== false;
  form.includeConsoleLogs.checked = settings.includeConsoleLogs !== false;
});

form.addEventListener('submit', (event) => {
  event.preventDefault();
  const settings = {
    serverUrl: form.serverUrl.value.trim(),
    token: form.token.value.trim(),
    projectId: form.projectId.value.trim(),
    includeScreenshots: form.includeScreenshots.checked,
    includeConsoleLogs: form.includeConsoleLogs.checked
  };
  statusEl.textContent = 'Saving…';
  chrome.runtime.sendMessage({ type: 'SAVE_SETTINGS', settings }, (response) => {
    if (chrome.runtime.lastError || !response?.ok) {
      statusEl.textContent = chrome.runtime.lastError?.message || 'Failed to save settings';
      return;
    }
    statusEl.textContent = 'Saved ✓';
    setTimeout(() => (statusEl.textContent = ''), 2000);
  });
});
