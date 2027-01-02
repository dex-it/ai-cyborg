import { BrowserWindow, type IpcMain, type IpcMainEvent, type IpcMainInvokeEvent } from 'electron';
import path from 'node:path';
import { parseFamily } from '../../shared/font-family.ts';
import type { CyborgService } from './service.ts';

export interface WindowDeps {
  /** Каталог сборки: preload и страница окна. */
  dist: string;
  background(): string;
  /** Рядом с чем открыть окно. */
  beside(): Electron.Rectangle | undefined;
}

/** Окно «Сессия Cyborg»: изолировано так же, как главное, и каналов главного окна не имеет. */
export class CyborgWindow {
  private win: BrowserWindow | null = null;
  /** Шрифт консоли из главного окна: хранилища у окон разные. */
  font = '';

  constructor(private readonly deps: WindowDeps) {}

  open(): void {
    if (this.win) {
      if (this.win.isMinimized()) this.win.restore();
      this.win.show();
      this.win.focus();
      return;
    }
    const near = this.deps.beside();
    const win = new BrowserWindow({
      width: 1180,
      height: 760,
      ...(near ? { x: near.x + 60, y: near.y + 60 } : {}),
      title: 'Сессия Cyborg',
      icon: path.join(this.deps.dist, 'icon.png'),
      backgroundColor: this.deps.background(),
      webPreferences: {
        partition: 'cyborg-session-window',
        preload: path.join(this.deps.dist, 'cyborg-preload.js'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    });
    // Пункты меню и их сочетания относятся к главному окну.
    if (process.platform !== 'darwin') win.removeMenu();
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.webContents.on('will-navigate', (event) => event.preventDefault());
    win.on('closed', () => {
      if (this.win === win) this.win = null;
    });
    this.win = win;
    void win.loadFile(path.join(this.deps.dist, 'renderer', 'cyborg.html'));
  }

  get focused(): boolean {
    return !!this.win?.isFocused();
  }

  owns(event: IpcMainEvent | IpcMainInvokeEvent): boolean {
    return !!this.win && event.sender === this.win.webContents && event.senderFrame === this.win.webContents.mainFrame;
  }

  setFont(family: unknown): void {
    this.font = parseFamily(family);
    this.send('cyborg:font', this.font);
  }

  send(channel: 'cyborg:data' | 'cyborg:view' | 'cyborg:font', payload: unknown): void {
    if (this.win && !this.win.isDestroyed()) this.win.webContents.send(channel, payload);
  }

  recolor(): void {
    this.win?.setBackgroundColor(this.deps.background());
  }

  destroy(): void {
    this.win?.destroy();
    this.win = null;
  }
}

export function registerCyborgChannels(ipc: IpcMain, window: CyborgWindow, service: CyborgService): void {
  const handle = (channel: string, run: (...args: unknown[]) => unknown): void =>
    ipc.handle(channel, (event, ...args: unknown[]) => {
      if (!window.owns(event)) throw new Error('Канал есть только у окна «Сессия Cyborg»');
      return run(...args);
    });
  handle('cyborg:open', () => ({ output: service.opened(), view: service.view(), font: window.font }));
  handle('cyborg:enable', (on) => service.setEnabled(on === true));
  handle('cyborg:model', (model) => service.setModel(model));
  handle('cyborg:restart', () => service.restart());
  handle('cyborg:press', (card, yes) => (typeof card === 'string' && typeof yes === 'boolean' ? service.press(card, yes) : 'Уже неактуально'));
  ipc.on('cyborg:write', (event, data: unknown) => window.owns(event) && service.write(data));
  ipc.on('cyborg:resize', (event, cols: unknown, rows: unknown) => window.owns(event) && service.resize(cols, rows));
}
