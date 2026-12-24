const path = require('node:path');
const fs = require('node:fs');
const { app, BrowserWindow, Tray, Menu, nativeImage, shell } = require('electron');

// Single-instance lock so clicking shortcut never opens duplicate windows
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
  process.exit(0);
}

// Configure writable userData path and unpacked chrome-extension path BEFORE loading server/db
process.env.TRACKER_DATA_DIR = path.join(app.getPath('userData'), 'data');
process.env.TRACKER_EXTENSION_DIR = app.isPackaged
  ? path.join(process.resourcesPath, 'chrome-extension')
  : path.join(__dirname, '..', 'chrome-extension');

const { startTrackerServer, stopTrackerServer, togglePause, PORT, HOST } = require('../src/server');

let mainWindow = null;
let tray = null;
let isQuitting = false;

function getIconPath() {
  if (process.platform === 'win32') {
    return path.join(__dirname, '..', 'assets', 'tracker.ico');
  }
  return path.join(__dirname, '..', 'assets', 'tracker.png');
}

function showMainWindow() {
  if (!mainWindow) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1240,
    height: 820,
    minWidth: 900,
    minHeight: 620,
    title: 'Мой трекер времени',
    icon: getIconPath(),
    autoHideMenuBar: true,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
    },
  });

  mainWindow.loadURL(`http://${HOST}:${PORT}`);

  // Open external links (Telegram, email) in system default browser/app
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('http://127.0.0.1:') || url.startsWith('http://localhost:')) {
      return { action: 'allow' };
    }
    shell.openExternal(url);
    return { action: 'deny' };
  });

  mainWindow.webContents.on('will-navigate', (e, url) => {
    if (
      !url.startsWith(`http://${HOST}:${PORT}`) &&
      !url.startsWith(`http://localhost:${PORT}`)
    ) {
      e.preventDefault();
      shell.openExternal(url);
    }
  });

  // Hide to tray instead of quitting when clicking X
  mainWindow.on('close', (e) => {
    if (!isQuitting) {
      e.preventDefault();
      mainWindow.hide();
    }
  });
}

function buildTrayMenu(paused = false) {
  const loginSettings = app.getLoginItemSettings();
  return Menu.buildFromTemplate([
    {
      label: 'Открыть «Трекер времени»',
      click: () => showMainWindow(),
    },
    { type: 'separator' },
    {
      label: paused ? '▶ Продолжить запись' : '⏸ Поставить на паузу',
      click: () => {
        const nowPaused = togglePause();
        tray.setContextMenu(buildTrayMenu(nowPaused));
        tray.setToolTip(nowPaused ? 'Трекер времени (на паузе)' : 'Трекер времени (запись идёт)');
      },
    },
    {
      label: 'Запускать при включении ПК',
      type: 'checkbox',
      checked: Boolean(loginSettings.openAtLogin),
      click: (item) => {
        app.setLoginItemSettings({ openAtLogin: item.checked });
      },
    },
    { type: 'separator' },
    {
      label: 'Выход (остановить трекер)',
      click: () => {
        isQuitting = true;
        stopTrackerServer();
        app.quit();
      },
    },
  ]);
}

function createTray() {
  const img = nativeImage
    .createFromPath(path.join(__dirname, '..', 'assets', 'tracker.png'))
    .resize({ width: 18, height: 18 });
  tray = new Tray(img);
  tray.setToolTip('Трекер времени (запись идёт)');
  tray.setContextMenu(buildTrayMenu(false));
  tray.on('click', () => showMainWindow());
  tray.on('double-click', () => showMainWindow());
}

app.on('second-instance', () => {
  showMainWindow();
});

app.whenReady().then(async () => {
  // Enable autostart on first launch of the installed app (user can toggle it off anytime in tray)
  if (app.isPackaged) {
    const markerPath = path.join(app.getPath('userData'), '.autostart-initialized');
    if (!fs.existsSync(markerPath)) {
      try {
        app.setLoginItemSettings({ openAtLogin: true });
        fs.writeFileSync(markerPath, '1', 'utf8');
      } catch {}
    }
  }

  await startTrackerServer();
  createWindow();
  createTray();

  app.on('activate', () => {
    showMainWindow();
  });
});

app.on('before-quit', () => {
  isQuitting = true;
  stopTrackerServer();
});
