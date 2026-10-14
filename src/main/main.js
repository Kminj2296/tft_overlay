'use strict';

const path = require('path');
const {
  app,
  BrowserWindow,
  globalShortcut,
  ipcMain,
  screen,
} = require('electron');
const { LcuConnector } = require('./lcu');
const { PlayCoverWatcher } = require('./playcover');
const { loadAll } = require('./datasource');

let overlayWindow = null;
let clickThrough = false;
let lcu = null;
let playcover = null;

function createOverlayWindow() {
  const { workArea } = screen.getPrimaryDisplay();

  overlayWindow = new BrowserWindow({
    width: 380,
    height: 620,
    x: workArea.x + workArea.width - 400,
    y: workArea.y + 40,
    transparent: true,
    frame: false,
    resizable: true,
    hasShadow: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    fullscreenable: false,
    minWidth: 300,
    minHeight: 360,
    webPreferences: {
      preload: path.join(__dirname, '..', 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  // Float above almost everything, including (borderless) fullscreen games.
  overlayWindow.setAlwaysOnTop(true, 'screen-saver');
  overlayWindow.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });

  overlayWindow.loadFile(path.join(__dirname, '..', 'renderer', 'overlay.html'));

  overlayWindow.on('closed', () => {
    overlayWindow = null;
  });
}

function toggleClickThrough() {
  if (!overlayWindow) return;
  clickThrough = !clickThrough;
  // forward:true lets us keep receiving hover so the UI can hint at the state.
  overlayWindow.setIgnoreMouseEvents(clickThrough, { forward: true });
  overlayWindow.webContents.send('click-through', clickThrough);
}

function toggleVisibility() {
  if (!overlayWindow) return;
  if (overlayWindow.isVisible()) overlayWindow.hide();
  else overlayWindow.show();
}

function registerShortcuts() {
  // Cmd+Shift+O : 클릭 통과(게임 조작) on/off
  globalShortcut.register('CommandOrControl+Shift+O', toggleClickThrough);
  // Cmd+Shift+H : 오버레이 숨기기/보이기
  globalShortcut.register('CommandOrControl+Shift+H', toggleVisibility);
}

async function refreshData(force = false) {
  const dataDir = path.join(__dirname, '..', 'data');
  const cacheDir = path.join(app.getPath('userData'), 'cache');
  try {
    const data = await loadAll({ dataDir, cacheDir, force });
    if (overlayWindow) overlayWindow.webContents.send('data-updated', data);
    return data;
  } catch (e) {
    if (overlayWindow) overlayWindow.webContents.send('data-error', String(e.message || e));
    return null;
  }
}

function startLcu() {
  lcu = new LcuConnector({ pollInterval: 2000 });
  lcu.on('connection', (connected) => {
    if (overlayWindow) overlayWindow.webContents.send('lcu-connection', connected);
  });
  lcu.on('phase', (phase) => {
    if (overlayWindow) overlayWindow.webContents.send('lcu-phase', phase);
  });
  lcu.start();
}

// TFT 모바일(iPad 앱)을 PlayCover로 실행 중인지 감지 — LCU가 없으므로 실행 여부만 안다.
function startPlayCoverWatcher() {
  playcover = new PlayCoverWatcher({ pollInterval: 3000 });
  playcover.on('running', (running) => {
    if (overlayWindow) overlayWindow.webContents.send('mobile-running', running);
  });
  playcover.start();
}

app.whenReady().then(() => {
  createOverlayWindow();
  registerShortcuts();
  startLcu();
  startPlayCoverWatcher();

  // 창이 콘텐츠를 다 읽은 뒤 데이터 전송 (캐시 우선 → 라이브 갱신)
  overlayWindow.webContents.once('did-finish-load', () => refreshData(false));

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createOverlayWindow();
  });
});

// Keep running with no visible windows (overlay-style app).
app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

app.on('will-quit', () => {
  globalShortcut.unregisterAll();
  if (lcu) lcu.stop();
  if (playcover) playcover.stop();
});

// --- IPC from renderer ---------------------------------------------------

ipcMain.on('set-ignore-mouse', (_e, ignore) => {
  if (overlayWindow) overlayWindow.setIgnoreMouseEvents(!!ignore, { forward: true });
});

ipcMain.on('set-opacity', (_e, value) => {
  if (overlayWindow) overlayWindow.setOpacity(Math.max(0.2, Math.min(1, value)));
});

ipcMain.on('refresh-data', () => refreshData(true));

ipcMain.on('quit-app', () => app.quit());
