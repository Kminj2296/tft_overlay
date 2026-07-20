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
const { loadAll, fetchCompDetail, normalizeCompDetail } = require('./datasource');

let overlayWindow = null;
let clickThrough = false;
let lcu = null;
// 최근 loadAll() 결과의 apiName -> {name,icon} 번역 맵. 조합 상세(배치도)를
// on-demand로 부를 때 재사용한다(렌더러에는 보내지 않음).
let lastMaps = {};
// compId -> 핵심 유닛 apiName 목록. comp_details가 곁들여진 비주력 픽까지
// 섞어서 주는 걸 정확히 걸러내는 데 쓴다.
let lastCompUnitApiNames = {};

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
    // macOS: 포커스가 없는 창의 첫 클릭이 "창 활성화"로만 소비되고 버튼까지
    // 전달되지 않는 문제를 막는다. 오버레이 창에서는 필수 옵션.
    acceptFirstMouse: true,
    webPreferences: {
      preload: path.join(__dirname, '..', 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      // preload가 번들 JSON을 fs로 읽어야 해서 샌드박스를 끈다.
      // contextIsolation은 유지되므로 렌더러(웹페이지)는 여전히 격리된다.
      sandbox: false,
    },
  });

  // Float above almost everything, including (borderless) fullscreen games.
  overlayWindow.setAlwaysOnTop(true, 'screen-saver');
  overlayWindow.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });

  overlayWindow.loadFile(path.join(__dirname, '..', 'renderer', 'overlay.html'));

  // 렌더러 console.log/error와 preload 오류를 이 터미널로 그대로 전달 (진단용)
  overlayWindow.webContents.on('console-message', (_e, _level, message) => {
    console.log('[renderer]', message);
  });
  overlayWindow.webContents.on('preload-error', (_e, preloadPath, error) => {
    console.error('[preload error]', preloadPath, error);
  });
  overlayWindow.webContents.on('did-finish-load', () => {
    console.log('[main] 렌더러 로드 완료');
  });
  overlayWindow.webContents.on('did-fail-load', (_e, code, desc) => {
    console.error('[main] 렌더러 로드 실패', code, desc);
  });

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
  const t0 = Date.now();
  console.log('[data] 갱신 시작...');
  try {
    const data = await loadAll({ dataDir, cacheDir, force });
    console.log(`[data] 완료 (${Date.now() - t0}ms):`, JSON.stringify(data.meta.status));
    const { _maps, _compUnitApiNames, ...publicData } = data;
    if (_maps) lastMaps = _maps;
    if (_compUnitApiNames) lastCompUnitApiNames = _compUnitApiNames;
    if (overlayWindow) overlayWindow.webContents.send('data-updated', publicData);
    return publicData;
  } catch (e) {
    console.log(`[data] 실패 (${Date.now() - t0}ms):`, e);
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

app.whenReady().then(() => {
  createOverlayWindow();
  registerShortcuts();
  startLcu();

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

// 조합 카드에서 "배치 보기"를 누를 때만 개별 호출 (20개 조합 전부를
// 새로고침마다 부르면 느린 네트워크에서 부담이 커서 on-demand로 처리).
ipcMain.handle('get-comp-detail', async (_e, compId) => {
  try {
    const json = await fetchCompDetail(compId);
    const coreUnitApiNames = lastCompUnitApiNames[compId] || null;
    const detail = normalizeCompDetail(json, lastMaps, coreUnitApiNames);
    if (!detail) throw new Error('comp_details: 응답 구조가 예상과 다름');
    return { ok: true, detail };
  } catch (e) {
    return { ok: false, error: String(e.message || e) };
  }
});
