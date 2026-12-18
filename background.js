const TOKEN_STORAGE_KEY = 'cordclean_session_token';
const SUPER_PROPS_STORAGE_KEY = 'cordclean_super_props';
const LOCKED_STORAGE_KEY = 'cordclean_locked';
const DISCORD_API_FILTER = {
  urls: [
    'https://discord.com/api/*',
    'https://ptb.discord.com/api/*',
    'https://canary.discord.com/api/*'
  ]
};

function isLikelyUserToken(value) {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (!trimmed || trimmed === 'undefined' || trimmed === 'null') return false;
  if (trimmed.startsWith('Bot ') || trimmed.startsWith('Bearer ')) return false;
  return trimmed.length >= 24;
}

chrome.webRequest.onBeforeSendHeaders.addListener(
  (details) => {
    if (details.initiator && details.initiator.startsWith('chrome-extension://')) {
      return;
    }
    if (!Array.isArray(details.requestHeaders)) return;

    let candidateToken = '';
    let candidateSuperProps = '';
    for (const header of details.requestHeaders) {
      if (!header.name) continue;
      const lower = header.name.toLowerCase();
      if (lower === 'authorization') {
        candidateToken = header.value ? header.value.trim() : '';
      } else if (lower === 'x-super-properties') {
        candidateSuperProps = header.value ? header.value.trim() : '';
      }
    }

    const toStore = {};
    if (isLikelyUserToken(candidateToken)) {
      toStore[TOKEN_STORAGE_KEY] = candidateToken;
    }
    if (candidateSuperProps && candidateSuperProps.length >= 16) {
      toStore[SUPER_PROPS_STORAGE_KEY] = candidateSuperProps;
    }
    if (Object.keys(toStore).length === 0) return;

    chrome.storage.session
      .get(LOCKED_STORAGE_KEY)
      .then((res) => {
        if (res && res[LOCKED_STORAGE_KEY]) return;
        return chrome.storage.session.set(toStore);
      })
      .catch(() => {});
  },
  DISCORD_API_FILTER,
  ['requestHeaders', 'extraHeaders']
);

chrome.action.onClicked.addListener(async () => {
  const appUrl = chrome.runtime.getURL('app.html');
  try {
    const existingTabs = await chrome.tabs.query({ url: appUrl });
    if (existingTabs.length > 0 && existingTabs[0].id !== undefined) {
      await chrome.tabs.update(existingTabs[0].id, { active: true });
      if (existingTabs[0].windowId !== undefined) {
        await chrome.windows.update(existingTabs[0].windowId, { focused: true }).catch(() => {});
      }
      return;
    }
  } catch {
    void 0;
  }
  await chrome.tabs.create({ url: appUrl });
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!sender || sender.id !== chrome.runtime.id) {
    sendResponse({ ok: false, error: 'Unauthorized sender' });
    return false;
  }

  if (!message || typeof message.type !== 'string') {
    sendResponse({ ok: false, error: 'Invalid message' });
    return false;
  }

  if (message.type === 'GET_TOKEN') {
    const unlock = Boolean(message.unlock);
    (async () => {
      if (unlock) {
        await chrome.storage.session.remove(LOCKED_STORAGE_KEY);
      }
      const res = await chrome.storage.session.get([
        TOKEN_STORAGE_KEY,
        SUPER_PROPS_STORAGE_KEY,
        LOCKED_STORAGE_KEY
      ]);
      if (res[LOCKED_STORAGE_KEY]) {
        sendResponse({ ok: true, token: null, superProperties: null, locked: true });
      } else {
        sendResponse({
          ok: true,
          token: res[TOKEN_STORAGE_KEY] || null,
          superProperties: res[SUPER_PROPS_STORAGE_KEY] || null,
          locked: false
        });
      }
    })().catch((err) => {
      sendResponse({ ok: false, error: String(err) });
    });
    return true;
  }

  if (message.type === 'SET_TOKEN') {
    const token = typeof message.token === 'string' ? message.token.trim().replace(/^"|"$/g, '') : '';
    if (!isLikelyUserToken(token)) {
      sendResponse({ ok: false, error: 'Token format looks invalid.' });
      return false;
    }
    chrome.storage.session
      .set({ [TOKEN_STORAGE_KEY]: token, [LOCKED_STORAGE_KEY]: false })
      .then(() => sendResponse({ ok: true }))
      .catch((err) => sendResponse({ ok: false, error: String(err) }));
    return true;
  }

  if (message.type === 'CLEAR_TOKEN') {
    const lock = message.lock !== false;
    (async () => {
      await chrome.storage.session.remove([TOKEN_STORAGE_KEY, SUPER_PROPS_STORAGE_KEY]);
      if (lock) {
        await chrome.storage.session.set({ [LOCKED_STORAGE_KEY]: true });
      }
      sendResponse({ ok: true });
    })().catch((err) => sendResponse({ ok: false, error: String(err) }));
    return true;
  }

  if (message.type === 'RELOAD_DISCORD_TAB') {
    (async () => {
      await chrome.storage.session.remove(LOCKED_STORAGE_KEY);
      const appTabs = await chrome.tabs.query({
        url: [
          'https://discord.com/channels/*',
          'https://discord.com/app*',
          'https://ptb.discord.com/channels/*',
          'https://ptb.discord.com/app*',
          'https://canary.discord.com/channels/*',
          'https://canary.discord.com/app*'
        ]
      });
      if (appTabs.length > 0 && appTabs[0].id !== undefined) {
        await chrome.tabs.reload(appTabs[0].id);
        sendResponse({ ok: true, action: 'reloaded' });
      } else {
        await chrome.tabs.create({ url: 'https://discord.com/app', active: false });
        sendResponse({ ok: true, action: 'opened' });
      }
    })().catch((err) => sendResponse({ ok: false, error: String(err) }));
    return true;
  }

  sendResponse({ ok: false, error: 'Unknown message type' });
  return false;
});
