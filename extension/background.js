const MENU_ID = 'update-this';
const LOG_BUFFER_LIMIT = 500;
const runPorts = new Set();
const tabLogBuffer = new Map();
const runState = new Map();

chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.create({
    id: MENU_ID,
    title: 'Update this…',
    contexts: ['all']
  }, () => {
    if (chrome.runtime.lastError) {
      console.warn('Context menu error', chrome.runtime.lastError.message);
    }
  });
});

chrome.runtime.onStartup?.addListener?.(() => {
  ensureContextMenu();
});

function ensureContextMenu() {
  chrome.contextMenus.remove(MENU_ID, () => {
    chrome.contextMenus.create({ id: MENU_ID, title: 'Update this…', contexts: ['all'] });
  });
}

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  if (info.menuItemId !== MENU_ID || !tab.id) return;
  try {
    const response = await chrome.tabs.sendMessage(tab.id, { type: 'REQUEST_PROMPT' });
    if (!response || !response.accepted) {
      return;
    }
    const settings = await getSettings();
    if (!settings.serverUrl) {
      sendToast(tab.id, {
        tone: 'error',
        message: 'Set the server URL in the extension options before running prompts.'
      });
      return;
    }
    if (!settings.projectId) {
      sendToast(tab.id, {
        tone: 'error',
        message: 'Set a project ID in Options to link this tab to a backend project.'
      });
      return;
    }
    const screenshots = settings.includeScreenshots !== false
      ? await captureScreenshots(tab, response.elementContext.box)
      : { full: null, element: null };

    const consoleLogs = collectLogsForTab(tab.id, settings.includeConsoleLogs !== false);

    const payload = {
      prompt: response.prompt,
      elementContext: response.elementContext,
      projectId: settings.projectId,
      requestId: crypto.randomUUID(),
      consoleLogs,
      screenshots
    };

    const run = await createRun(settings, payload);
    registerRun(run, tab.id);
  } catch (error) {
    console.error('Failed to start run', error);
    if (tab.id) {
      sendToast(tab.id, {
        tone: 'error',
        message: error?.message || 'Failed to start run.'
      });
    }
  }
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  switch (message?.type) {
    case 'CONSOLE_EVENT':
      if (sender?.tab?.id != null) {
        bufferLogEvent(sender.tab.id, message.entry);
      }
      break;
    case 'GET_SETTINGS':
      getSettings().then((settings) => sendResponse(settings));
      return true;
    case 'SAVE_SETTINGS':
      chrome.storage.sync.set(message.settings, () => {
        sendResponse({ ok: !chrome.runtime.lastError });
      });
      return true;
    case 'CLEAR_LOGS':
      if (sender?.tab?.id != null) {
        tabLogBuffer.delete(sender.tab.id);
      }
      break;
    default:
      break;
  }
  return false;
});

chrome.runtime.onConnect.addListener((port) => {
  runPorts.add(port);
  port.onDisconnect.addListener(() => runPorts.delete(port));
  port.onMessage.addListener((message) => {
    if (message?.type === 'SUBSCRIBE_RUN') {
      const current = runState.get(message.runId);
      if (current) {
        port.postMessage({ type: 'RUN_STATE', payload: current });
      }
    }
  });
});

async function getSettings() {
  return new Promise((resolve) => {
    chrome.storage.sync.get({
      serverUrl: '',
      token: '',
      projectId: '',
      includeScreenshots: true,
      includeConsoleLogs: true
    }, resolve);
  });
}

function sendToast(tabId, payload) {
  if (tabId == null) return;
  const promise = chrome.tabs.sendMessage(tabId, { type: 'SHOW_TOAST', payload });
  if (promise && typeof promise.catch === 'function') {
    promise.catch(() => undefined);
  }
}

function bufferLogEvent(tabId, entry) {
  const list = tabLogBuffer.get(tabId) || [];
  list.push({ ...entry, ts: entry.ts || Date.now() });
  if (list.length > LOG_BUFFER_LIMIT) {
    list.splice(0, list.length - LOG_BUFFER_LIMIT);
  }
  tabLogBuffer.set(tabId, list);
}

function collectLogsForTab(tabId, include) {
  if (!include) return [];
  return tabLogBuffer.get(tabId) || [];
}

async function captureScreenshots(tab, box) {
  if (!box) {
    return { full: null, element: null };
  }
  try {
    const full = await chrome.tabs.captureVisibleTab(tab.windowId, { format: 'png' });
    const element = await cropDataUrl(full, box);
    return { full, element };
  } catch (error) {
    console.warn('captureScreenshots fallback', error);
    return { full: null, element: null };
  }
}

async function cropDataUrl(dataUrl, box) {
  try {
    const res = await fetch(dataUrl);
    const blob = await res.blob();
    const bitmap = await createImageBitmap(blob);
    const scale = box.devicePixelRatio || 1;
    const canvas = new OffscreenCanvas(Math.max(1, Math.round(box.width * scale)), Math.max(1, Math.round(box.height * scale)));
    const ctx = canvas.getContext('2d');
    ctx.drawImage(
      bitmap,
      Math.max(0, Math.round((box.x + box.scrollX) * scale)),
      Math.max(0, Math.round((box.y + box.scrollY) * scale)),
      Math.max(1, Math.round(box.width * scale)),
      Math.max(1, Math.round(box.height * scale)),
      0,
      0,
      Math.max(1, Math.round(box.width * scale)),
      Math.max(1, Math.round(box.height * scale))
    );
    const croppedBlob = await canvas.convertToBlob({ type: 'image/png' });
    const arrayBuffer = await croppedBlob.arrayBuffer();
    const base64 = btoa(String.fromCharCode(...new Uint8Array(arrayBuffer)));
    return `data:image/png;base64,${base64}`;
  } catch (error) {
    console.warn('cropDataUrl failed', error);
    return null;
  }
}

async function createRun(settings, payload) {
  const url = new URL('/v1/runs', settings.serverUrl).toString();
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(settings.token ? { 'Authorization': `Bearer ${settings.token}` } : {})
    },
    body: JSON.stringify(payload)
  });

  if (!res.ok) {
    const text = await res.text();
    throw new Error(`Server responded with ${res.status}: ${text}`);
  }
  const run = await res.json();
  runState.set(run.id, run);
  broadcastRun(run);
  if (run.streamUrl) {
    connectStream(run, settings);
  }
  return run;
}

function broadcastRun(run) {
  for (const port of runPorts) {
    try {
      port.postMessage({ type: 'RUN_STATE', payload: run });
    } catch (error) {
      console.warn('Broadcast error', error);
    }
  }
}

function registerRun(run, tabId) {
  if (tabId != null) {
    tabLogBuffer.delete(tabId);
  }
  broadcastRun(run);
}

function connectStream(run, settings) {
  try {
    const streamUrl = new URL(run.streamUrl, settings.serverUrl);
    if (settings.token) {
      streamUrl.searchParams.set('token', settings.token);
    }
    const eventSource = new EventSource(streamUrl.toString());
    eventSource.onmessage = (event) => {
      try {
        const data = JSON.parse(event.data);
        const updated = { ...runState.get(run.id), ...data };
        runState.set(run.id, updated);
        broadcastRun(updated);
      } catch (error) {
        console.warn('Failed to parse stream event', error);
      }
    };
    eventSource.onerror = () => {
      eventSource.close();
    };
  } catch (error) {
    console.warn('Stream connection failed', error);
  }
}
