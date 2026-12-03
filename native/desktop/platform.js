/* global chrome, location, window, localStorage, sessionStorage, URL, CustomEvent */
(() => {
  if (window.top !== window || location.origin !== 'https://valrecall.local' || !chrome.webview)
    return;
  const post = (kind, value) => chrome.webview.postMessage({ kind, value });
  const listeners = () => {
    const set = new Set();
    return {
      addListener: (fn) => set.add(fn),
      removeListener: (fn) => set.delete(fn),
      emit: (...args) => [...set].map((fn) => fn(...args)),
    };
  };
  const changed = listeners(),
    messages = listeners(),
    alarm = listeners(),
    clicked = listeners();
  const storage = (area, store) => {
    const library = localStorage.getItem('valrecall.desktop.library');
    const prefix =
      library && /^valrecall-migration-[0-9a-f-]{36}$/.test(library) ? library + ':' : 'vr:';
    const read = (key) => JSON.parse(store.getItem(prefix + key) ?? 'null');
    return {
      async get(keys = null) {
        const names =
          keys === null
            ? Object.keys(store)
                .filter((k) => k.startsWith(prefix))
                .map((k) => k.slice(prefix.length))
            : typeof keys === 'string'
              ? [keys]
              : Array.isArray(keys)
                ? keys
                : Object.keys(keys);
        const out = {};
        for (const key of names) {
          if (store.getItem(prefix + key) !== null) out[key] = read(key);
          else if (keys && !Array.isArray(keys) && typeof keys === 'object') out[key] = keys[key];
        }
        return out;
      },
      async set(entries) {
        const changes = {};
        for (const [key, value] of Object.entries(entries)) {
          const serialized = JSON.stringify(value);
          if (store.getItem(prefix + key) === serialized) continue;
          changes[key] = { oldValue: read(key), newValue: value };
          store.setItem(prefix + key, serialized);
        }
        if (Object.keys(changes).length) changed.emit(changes, area);
      },
      async remove(keys) {
        const changes = {};
        for (const key of [keys].flat()) {
          if (store.getItem(prefix + key) === null) continue;
          changes[key] = { oldValue: read(key) };
          store.removeItem(prefix + key);
        }
        if (Object.keys(changes).length) changed.emit(changes, area);
      },
    };
  };
  const nativeMessages = listeners(),
    disconnected = listeners(),
    notifications = new Map();
  const runtime = {
    id: 'valrecall-desktop',
    getManifest: () => ({ version: '__VALRECALL_DESKTOP_VERSION__', name: 'ValRecall Desktop' }),
    getURL: (path) => new URL(path, location.origin).href,
    onMessage: messages,
    onStartup: listeners(),
    onInstalled: listeners(),
    onSuspend: listeners(),
    sendMessage: (message) =>
      new Promise((resolve, reject) => {
        try {
          const result = messages.emit(message, { id: runtime.id, url: location.href }, resolve);
          if (!result.includes(true)) resolve(undefined);
        } catch (error) {
          reject(error);
        }
      }),
    connectNative(name) {
      if (name !== 'com.valrecall.sync') throw Error('未知本机服务。');
      post('syncOpen', null);
      return {
        onMessage: nativeMessages,
        onDisconnect: disconnected,
        postMessage: (v) => post('syncPost', v),
        disconnect: () => post('syncClose', null),
      };
    },
  };
  Object.assign(chrome, {
    runtime,
    storage: {
      local: storage('local', localStorage),
      session: storage('session', sessionStorage),
      onChanged: changed,
    },
    permissions: {
      contains: async (p) =>
        p?.permissions?.every((name) => name === 'nativeMessaging') === true && !p.origins?.length,
      request: async (p) => chrome.permissions.contains(p),
    },
    alarms: {
      onAlarm: alarm,
      create: async (name, info) => post('alarm', { name, when: info.when }),
      clear: async (name) => {
        post('clearAlarm', name);
        return true;
      },
    },
    notifications: {
      onClicked: clicked,
      onButtonClicked: listeners(),
      getPermissionLevel: async () => 'granted',
      create: async (id, options) => {
        notifications.set(id, true);
        post('notify', { id, title: options.title, message: options.message });
        return id;
      },
      getAll: async () => Object.fromEntries(notifications),
      clear: async (id) => {
        post('clearNotification', id);
        return notifications.delete(id);
      },
    },
  });
  chrome.webview.addEventListener('message', ({ data }) => {
    switch (data.kind) {
      case 'alarm':
        alarm.emit({ name: data.value });
        break;
      case 'notification':
        clicked.emit(data.value);
        break;
      case 'syncMessage':
        nativeMessages.emit(data.value);
        break;
      case 'syncDisconnected':
        disconnected.emit();
        break;
      case 'inboxItem':
        window.dispatchEvent(new CustomEvent('valrecall-inbox-item', { detail: data.value }));
        break;
      case 'focusCommand':
        window.dispatchEvent(
          new CustomEvent('valrecall-focus-command', { detail: data.value, cancelable: true }),
        );
        break;
    }
  });
  window.valRecallDesktop = {
    focus: (value) => post('focus', value),
    open: (url) => post('open', url),
    next: () => post('inboxNext', null),
    receipt: (digest, ok) => post(ok ? 'inboxSaved' : 'inboxRejected', digest),
  };
})();
