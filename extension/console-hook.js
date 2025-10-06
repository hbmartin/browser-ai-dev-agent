(() => {
  if (window.__UPDATE_THIS_CONSOLE__) return;
  window.__UPDATE_THIS_CONSOLE__ = true;

  const levels = ['log', 'info', 'warn', 'error', 'debug'];
  const originals = {};

  const serializeArg = (value) => {
    if (value instanceof Error) {
      return {
        type: 'error',
        name: value.name,
        message: value.message,
        stack: value.stack
      };
    }
    if (value === undefined) {
      return { type: 'undefined' };
    }
    if (value === null) {
      return null;
    }
    if (typeof value === 'function') {
      return { type: 'function', name: value.name || 'anonymous' };
    }
    try {
      return JSON.parse(JSON.stringify(value));
    } catch (_) {
      try {
        return String(value);
      } catch (error) {
        return '[unserializable]';
      }
    }
  };

  const emit = (level, args) => {
    try {
      window.postMessage({
        source: 'update-this-console',
        payload: {
          level,
          args: Array.from(args).map(serializeArg),
          pageUrl: window.location.href,
          ts: Date.now()
        }
      }, '*');
    } catch (error) {
      // Ignore postMessage failures.
    }
  };

  for (const level of levels) {
    originals[level] = console[level];
    console[level] = function patchedConsole(...args) {
      emit(level, args);
      try {
        originals[level].apply(console, args);
      } catch (error) {
        // Fallback to default log to avoid breaking console.
        Function.prototype.apply.call(originals.log || originals.info || console.log, console, args);
      }
    };
  }

  window.addEventListener('error', (event) => {
    emit('error', [
      {
        type: 'runtime-error',
        message: event.message,
        filename: event.filename,
        lineno: event.lineno,
        colno: event.colno,
        stack: event.error?.stack || null
      }
    ]);
  });

  window.addEventListener('unhandledrejection', (event) => {
    emit('error', [
      {
        type: 'unhandled-rejection',
        reason: serializeArg(event.reason)
      }
    ]);
  });
})();
