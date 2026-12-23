const API_URL = 'http://127.0.0.1:47321/api/chrome-heartbeat';

async function getProfileName() {
  const data = await chrome.storage.local.get(['profileName']);
  return (data.profileName || '').trim();
}

async function sendHeartbeat(explicitFocus = null) {
  const profileName = await getProfileName();
  if (!profileName) return;

  try {
    const win = await chrome.windows.getLastFocused({ populate: true });
    if (!win || !win.tabs) return;
    const activeTab = win.tabs.find((t) => t.active);
    if (!activeTab) return;

    const isFocused = explicitFocus !== null ? explicitFocus : Boolean(win.focused);

    await fetch(API_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        profileName,
        url: activeTab.url || '',
        title: activeTab.title || '',
        isFocused,
      }),
    });
  } catch {
    // Tracker server might be offline — ignore silently
  }
}

chrome.tabs.onActivated.addListener(() => sendHeartbeat(true));

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (tab.active && (changeInfo.url || changeInfo.title || changeInfo.status === 'complete')) {
    sendHeartbeat();
  }
});

chrome.windows.onFocusChanged.addListener((windowId) => {
  if (windowId !== chrome.windows.WINDOW_ID_NONE) {
    sendHeartbeat(true);
  }
});

chrome.alarms.create('trackerPing', { periodInMinutes: 0.25 });
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === 'trackerPing') {
    sendHeartbeat();
  }
});

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg && msg.type === 'PROFILE_UPDATED') {
    sendHeartbeat(true).then(() => sendResponse({ ok: true }));
    return true;
  }
});
