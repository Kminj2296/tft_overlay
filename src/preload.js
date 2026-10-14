'use strict';

const fs = require('fs');
const path = require('path');
const { contextBridge, ipcRenderer } = require('electron');

function readData(name) {
  try {
    const file = path.join(__dirname, 'data', `${name}.json`);
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    return null;
  }
}

contextBridge.exposeInMainWorld('overlay', {
  // static reference data (patch-editable JSON)
  data: {
    rollOdds: readData('rollOdds'),
    poolSizes: readData('poolSizes'),
    items: readData('items'),
    traits: readData('traits'),
    comps: readData('comps'),
  },

  // main -> renderer events
  onClickThrough: (cb) => ipcRenderer.on('click-through', (_e, v) => cb(v)),
  onLcuConnection: (cb) => ipcRenderer.on('lcu-connection', (_e, v) => cb(v)),
  onLcuPhase: (cb) => ipcRenderer.on('lcu-phase', (_e, v) => cb(v)),
  onMobileRunning: (cb) => ipcRenderer.on('mobile-running', (_e, v) => cb(v)),
  onDataUpdated: (cb) => ipcRenderer.on('data-updated', (_e, v) => cb(v)),
  onDataError: (cb) => ipcRenderer.on('data-error', (_e, v) => cb(v)),

  // renderer -> main commands
  refresh: () => ipcRenderer.send('refresh-data'),
  setIgnoreMouse: (ignore) => ipcRenderer.send('set-ignore-mouse', ignore),
  setOpacity: (value) => ipcRenderer.send('set-opacity', value),
  quit: () => ipcRenderer.send('quit-app'),
});
