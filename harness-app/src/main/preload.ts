import { contextBridge, ipcRenderer } from 'electron';
import { exposeViewBridge, inWindowDocument, windowApi } from '@cyborg-harness/electron/preload';
import type { Reply } from '@cyborg-harness/electron/window';

const api = { ...windowApi(), createWorkspace: (): Promise<Reply> => ipcRenderer.invoke('workspace:create') };

/** Мост окна под именем `window.cyborgApp`. */
export type AppApi = typeof api;

exposeViewBridge();
if (inWindowDocument()) contextBridge.exposeInMainWorld('cyborgApp', api);
