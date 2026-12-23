const input = document.getElementById('profileName');
const saveBtn = document.getElementById('saveBtn');
const openBtn = document.getElementById('openBtn');
const dot = document.getElementById('dot');
const statusText = document.getElementById('statusText');

async function checkServer() {
  try {
    const res = await fetch('http://127.0.0.1:47321/api/status');
    if (res.ok) {
      dot.className = 'dot ok';
      statusText.textContent = 'Трекер подключён и работает';
      return true;
    }
  } catch {
    // offline
  }
  dot.className = 'dot err';
  statusText.textContent = 'Трекер не запущен на ПК';
  return false;
}

chrome.storage.local.get(['profileName'], (data) => {
  if (data.profileName) input.value = data.profileName;
});

saveBtn.addEventListener('click', async () => {
  const val = input.value.trim();
  await chrome.storage.local.set({ profileName: val });
  chrome.runtime.sendMessage({ type: 'PROFILE_UPDATED' });
  saveBtn.textContent = 'Сохранено!';
  setTimeout(() => (saveBtn.textContent = 'Сохранить имя профиля'), 1500);
  checkServer();
});

openBtn.addEventListener('click', () => {
  chrome.tabs.create({ url: 'http://127.0.0.1:47321' });
});

checkServer();
