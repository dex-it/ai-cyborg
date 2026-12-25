import { contextBridge, ipcRenderer } from 'electron';
import { exposeViewBridge, inWindowDocument, windowApi } from '@cyborg-harness/electron/preload';
import type { Reply } from '@cyborg-harness/electron/window';
import { guardDrops } from './drop-guard.ts';

const api = {
  ...windowApi(),
  workspaceForm: (): Promise<{ home: string; sep: string; firstRun: boolean }> => ipcRenderer.invoke('workspace:form'),
  pickWorkspaceDir: (dir?: string): Promise<string | null> => ipcRenderer.invoke('workspace:pick-dir', dir),
  createWorkspace: (request: { name: string; file: string }): Promise<{ error?: string; exists?: boolean }> => ipcRenderer.invoke('workspace:create', request),
  openOfferedWorkspace: (file: string): Promise<Reply> => ipcRenderer.invoke('workspace:open-offered', file),
};

/** Мост окна под именем `window.cyborgApp`. */
export type AppApi = typeof api;

exposeViewBridge();
// Preload идёт в каждом кадре: перетаскивание над видом в кадр окна не всплывает.
guardDrops(window);
if (inWindowDocument()) contextBridge.exposeInMainWorld('cyborgApp', api);
