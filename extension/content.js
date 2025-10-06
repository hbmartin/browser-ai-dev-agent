const MAX_HTML_SNIPPET = 20000;
const MAX_TEXT_CONTENT = 2000;
const STYLE_PROPS = [
  'color',
  'background-color',
  'font-size',
  'font-weight',
  'font-family',
  'font-style',
  'line-height',
  'letter-spacing',
  'text-align',
  'text-transform',
  'display',
  'position',
  'top',
  'right',
  'bottom',
  'left',
  'margin-top',
  'margin-right',
  'margin-bottom',
  'margin-left',
  'padding-top',
  'padding-right',
  'padding-bottom',
  'padding-left',
  'border-width',
  'border-style',
  'border-color',
  'border-radius',
  'box-shadow',
  'opacity',
  'width',
  'height'
];

let lastContextEvent = null;
let modalTemplateHtml = null;
let modalStyleHref = null;
let activeModal = null;

init();

function init() {
  document.addEventListener('contextmenu', handleContextMenu, { capture: true });
  injectConsoleHook();
  window.addEventListener('message', relayConsoleMessage, false);
}

function handleContextMenu(event) {
  const target = event.target instanceof Element ? event.target : null;
  if (!target) return;
  lastContextEvent = {
    element: target,
    clientX: event.clientX,
    clientY: event.clientY,
    pageX: event.pageX,
    pageY: event.pageY,
    scrollX: window.scrollX,
    scrollY: window.scrollY,
    time: Date.now()
  };
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message?.type === 'REQUEST_PROMPT') {
    handlePromptRequest().then(sendResponse).catch((error) => {
      console.error('REQUEST_PROMPT failed', error);
      sendResponse({ accepted: false, error: error?.message });
    });
    return true;
  }
  if (message?.type === 'SHOW_TOAST') {
    showToast(message.payload);
    sendResponse?.({ ok: true });
    return false;
  }
  return false;
});

async function handlePromptRequest() {
  const target = resolveTarget();
  if (!target) {
    return { accepted: false, reason: 'no-target' };
  }
  const elementContext = buildElementContext(target);
  const promptResult = await showPromptModal(elementContext);
  if (!promptResult.accepted) {
    return { accepted: false };
  }
  return { accepted: true, prompt: promptResult.prompt, elementContext };
}

function resolveTarget() {
  if (!lastContextEvent) return null;
  const { element, clientX, clientY } = lastContextEvent;
  if (element?.isConnected) return element;
  if (typeof clientX === 'number' && typeof clientY === 'number') {
    return document.elementFromPoint(clientX, clientY);
  }
  return null;
}

function buildElementContext(element) {
  const rect = element.getBoundingClientRect();
  const box = {
    x: rect.x,
    y: rect.y,
    top: rect.top,
    left: rect.left,
    width: rect.width,
    height: rect.height,
    scrollX: window.scrollX,
    scrollY: window.scrollY,
    devicePixelRatio: window.devicePixelRatio || 1
  };

  const selectors = computeSelectors(element);
  const domPath = computeDomPath(element);
  const htmlSnippet = sanitizeHtmlSnippet(element.outerHTML || '', element);
  const surroundingHtml = sanitizeHtmlSnippet(element.parentElement?.outerHTML || '', element.parentElement);
  const textContent = extractTextContent(element);
  const computedStyles = collectComputedStyles(element);
  const frameworkHints = collectFrameworkHints(element);
  const consoleMeta = {
    timestamp: Date.now()
  };

  return {
    selectors,
    domPath,
    htmlSnippet,
    surroundingHtml,
    textContent,
    computedStyles,
    box,
    frameworkHints,
    url: window.location.href,
    title: document.title,
    viewport: {
      width: window.innerWidth,
      height: window.innerHeight
    },
    userAgent: navigator.userAgent,
    consoleMeta
  };
}

function computeSelectors(element) {
  return {
    css: getUniqueSelector(element),
    short: getShortSelector(element),
    xpath: getXPath(element)
  };
}

function getUniqueSelector(element) {
  if (element.id) {
    return `#${CSS.escape(element.id)}`;
  }
  const parts = [];
  let node = element;
  while (node && node.nodeType === Node.ELEMENT_NODE && node !== document.documentElement) {
    let part = node.nodeName.toLowerCase();
    if (node.id) {
      part += `#${CSS.escape(node.id)}`;
      parts.unshift(part);
      break;
    }
    const classList = Array.from(node.classList).slice(0, 3).map((cls) => `.${CSS.escape(cls)}`);
    part += classList.join('');
    const siblingIndex = getSiblingIndex(node);
    if (siblingIndex > 1) {
      part += `:nth-of-type(${siblingIndex})`;
    }
    parts.unshift(part);
    node = node.parentElement;
  }
  if (node === document.documentElement) {
    parts.unshift('html');
  }
  const selector = parts.join(' > ');
  if (document.querySelectorAll(selector).length === 1) {
    return selector;
  }
  return selector;
}

function getShortSelector(element) {
  if (element.id) return `#${CSS.escape(element.id)}`;
  const classes = Array.from(element.classList).slice(0, 2);
  if (classes.length) {
    return `${element.tagName.toLowerCase()}.${classes.map((cls) => CSS.escape(cls)).join('.')}`;
  }
  return element.tagName.toLowerCase();
}

function getXPath(element) {
  if (element.nodeType !== Node.ELEMENT_NODE) {
    return '';
  }
  const segments = [];
  let node = element;
  while (node && node.nodeType === Node.ELEMENT_NODE) {
    let segment = node.tagName.toLowerCase();
    const position = getSiblingIndex(node);
    if (position > 1) {
      segment += `[${position}]`;
    }
    segments.unshift(segment);
    node = node.parentElement;
  }
  return `/${segments.join('/')}`;
}

function getSiblingIndex(element) {
  if (!element.parentElement) return 1;
  const tagName = element.tagName;
  let index = 1;
  let sibling = element.previousElementSibling;
  while (sibling) {
    if (sibling.tagName === tagName) {
      index += 1;
    }
    sibling = sibling.previousElementSibling;
  }
  return index;
}

function computeDomPath(element) {
  const trail = [];
  let node = element;
  while (node && node.nodeType === Node.ELEMENT_NODE) {
    trail.unshift({
      tag: node.tagName.toLowerCase(),
      id: node.id || null,
      classes: Array.from(node.classList),
      role: node.getAttribute('role') || null
    });
    node = node.parentElement;
  }
  return trail;
}

function sanitizeHtmlSnippet(html, element) {
  if (!html) return '';
  if (isSensitiveElement(element)) {
    return '<!-- redacted sensitive element -->';
  }
  let trimmed = html.trim();
  if (trimmed.length > MAX_HTML_SNIPPET) {
    trimmed = trimmed.slice(0, MAX_HTML_SNIPPET) + '\n<!-- trimmed -->';
  }
  trimmed = trimmed.replace(/((?:password|secret|token)=['"])([^'"\s>]+)(['"])/gi, '$1***$3');
  trimmed = trimmed.replace(/(<script[\s\S]*?>)[\s\S]*?<\/script>/gi, '$1<!-- removed --></script>');
  return trimmed;
}

function extractTextContent(element) {
  if (isSensitiveElement(element)) return '';
  const text = element.innerText || element.textContent || '';
  let sanitized = text.replace(/\s+/g, ' ').trim();
  if (sanitized.length > MAX_TEXT_CONTENT) {
    sanitized = sanitized.slice(0, MAX_TEXT_CONTENT) + '…';
  }
  sanitized = sanitized.replace(/\b\d{12,16}\b/g, '****');
  return sanitized;
}

function isSensitiveElement(element) {
  if (!(element instanceof Element)) return false;
  if (element.matches('input[type="password" i], input[data-sensitive], input[name*="password" i], textarea[name*="password" i]')) {
    return true;
  }
  if (element.closest('[data-sensitive], [data-contains-secret]')) {
    return true;
  }
  return false;
}

function collectComputedStyles(element) {
  const computed = getComputedStyle(element);
  const snapshot = {};
  for (const prop of STYLE_PROPS) {
    snapshot[prop] = computed.getPropertyValue(prop);
  }
  return snapshot;
}

function collectFrameworkHints(element) {
  const hints = {};
  const reactRoot = element.closest('[data-reactroot], [data-reactid]');
  if (reactRoot) {
    hints.react = true;
  }
  const vueOwner = findVueComponent(element);
  if (vueOwner) {
    hints.vue = vueOwner;
  }
  if (element.closest('[ng-version]')) {
    hints.angular = true;
  }
  if (element.closest('[sveltekit\:component], [data-sveltekit]')) {
    hints.svelte = true;
  }
  const datasetHints = {};
  if (element.dataset?.testid) datasetHints.testId = element.dataset.testid;
  if (element.getAttribute('aria-label')) datasetHints.ariaLabel = element.getAttribute('aria-label');
  if (Object.keys(datasetHints).length) {
    hints.dataset = datasetHints;
  }
  return hints;
}

function findVueComponent(element) {
  let node = element;
  while (node) {
    const vueComponent = node.__vueParentComponent || node.__vue__;
    if (vueComponent) {
      const name = vueComponent.type?.name || vueComponent.$options?.name;
      return name || 'anonymous';
    }
    node = node.parentElement;
  }
  return null;
}

async function showPromptModal(context) {
  await ensureModalAssets();
  if (activeModal) {
    activeModal.remove();
    activeModal = null;
  }
  const host = document.createElement('div');
  host.setAttribute('data-update-this-modal', '');
  host.style.all = 'initial';
  host.style.position = 'fixed';
  host.style.inset = '0';
  host.style.zIndex = '2147483647';
  const shadow = host.attachShadow({ mode: 'open' });
  const link = document.createElement('link');
  link.rel = 'stylesheet';
  link.href = modalStyleHref;
  shadow.appendChild(link);
  const template = document.createElement('div');
  template.innerHTML = modalTemplateHtml;
  const modal = template.firstElementChild;
  shadow.appendChild(modal);
  document.documentElement.appendChild(host);
  activeModal = host;

  const promptField = shadow.querySelector('textarea[name="update-this-prompt"]');
  const submitButton = shadow.querySelector('button[data-action="submit"]');
  const cancelButton = shadow.querySelector('button[data-action="cancel"]');
  const snippetEl = shadow.querySelector('[data-element-snippet]');
  const selectorEl = shadow.querySelector('[data-element-selector]');

  if (snippetEl) {
    snippetEl.textContent = context.textContent || '(no visible text)';
  }
  if (selectorEl) {
    selectorEl.textContent = context.selectors.css || context.selectors.short;
  }

  promptField?.focus();

  return new Promise((resolve) => {
    const cleanup = () => {
      if (activeModal === host) {
        activeModal.remove();
        activeModal = null;
      }
    };
    const accept = () => {
      const value = promptField?.value?.trim();
      if (!value) {
        promptField?.classList.add('is-invalid');
        promptField?.focus();
        return;
      }
      cleanup();
      resolve({ accepted: true, prompt: value });
    };
    const cancel = () => {
      cleanup();
      resolve({ accepted: false });
    };
    submitButton?.addEventListener('click', accept);
    cancelButton?.addEventListener('click', cancel);
    shadow.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        cancel();
      }
      if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
        event.preventDefault();
        accept();
      }
    });
  });
}

async function ensureModalAssets() {
  if (!modalTemplateHtml) {
    const html = await fetch(chrome.runtime.getURL('prompt-modal.html')).then((res) => res.text());
    modalTemplateHtml = html;
  }
  if (!modalStyleHref) {
    modalStyleHref = chrome.runtime.getURL('prompt-modal.css');
  }
}

function injectConsoleHook() {
  const existing = document.querySelector('script[data-update-this-console]');
  if (existing) return;
  const script = document.createElement('script');
  script.dataset.updateThisConsole = 'true';
  script.src = chrome.runtime.getURL('console-hook.js');
  (document.head || document.documentElement).appendChild(script);
  script.remove();
}

function relayConsoleMessage(event) {
  if (event.source !== window) return;
  const data = event.data;
  if (!data || data.source !== 'update-this-console') return;
  chrome.runtime.sendMessage({
    type: 'CONSOLE_EVENT',
    entry: data.payload
  });
}

function showToast(payload = {}) {
  const message = typeof payload.message === 'string' ? payload.message : String(payload);
  const tone = payload.tone === 'error' ? 'error' : 'info';
  const existing = document.querySelector('[data-update-this-toast]');
  if (existing) {
    existing.remove();
  }
  const host = document.createElement('div');
  host.dataset.updateThisToast = 'true';
  host.style.position = 'fixed';
  host.style.bottom = '24px';
  host.style.right = '24px';
  host.style.zIndex = '2147483647';
  host.style.padding = '12px 16px';
  host.style.borderRadius = '999px';
  host.style.fontFamily = 'system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
  host.style.fontSize = '13px';
  host.style.boxShadow = '0 10px 25px rgba(15, 23, 42, 0.18)';
  host.style.background = tone === 'error' ? 'rgba(220, 38, 38, 0.95)' : 'rgba(37, 99, 235, 0.95)';
  host.style.color = '#ffffff';
  host.textContent = message;
  document.documentElement.appendChild(host);
  setTimeout(() => host.remove(), 4000);
}
