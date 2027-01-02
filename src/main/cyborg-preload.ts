import { contextBridge, ipcRenderer } from 'electron';
import type { CyborgWindowApi } from '../shared/cyborg-window';

const api: CyborgWindowApi = {
  platform: process.platform,
  open: () => ipcRenderer.invoke('cyborg:open'),
  enable: (on) => ipcRenderer.invoke('cyborg:enable', on),
  setModel: (model) => ipcRenderer.invoke('cyborg:model', model),
  restart: () => ipcRenderer.invoke('cyborg:restart'),
  press: (card, yes) => ipcRenderer.invoke('cyborg:press', card, yes),
  write: (data) => ipcRenderer.send('cyborg:write', data),
  resize: (cols, rows) => ipcRenderer.send('cyborg:resize', cols, rows),
  onData: (listener) => void ipcRenderer.on('cyborg:data', (_event, output) => listener(output)),
  onView: (listener) => void ipcRenderer.on('cyborg:view', (_event, view) => listener(view)),
  onFont: (listener) => void ipcRenderer.on('cyborg:font', (_event, family) => listener(family)),
};

contextBridge.exposeInMainWorld('cyborgWindow', api);
