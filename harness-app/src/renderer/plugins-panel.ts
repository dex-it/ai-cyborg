// Окно «Плагины»: что работает, что нет и почему, журнал ядра.

import type { PluginRow, PluginState, PluginsSnapshot } from '@cyborg-harness/electron/window';
import { button, byId, el } from './dom.ts';

const STATES: Readonly<Record<PluginState, string>> = { active: 'Работает', waiting: 'Ждёт вызова', restarting: 'Перезапуск', stopped: 'Выключен', disabled: 'Не включён' };
const ORDER: Readonly<Record<PluginState, number>> = { stopped: 0, restarting: 1, active: 2, waiting: 3, disabled: 4 };
const JOURNAL_LINES = 200;

export class PluginsPanel {
  private readonly dialog = byId('plugins-panel', HTMLDialogElement);
  private readonly list = byId('plugins-list', HTMLElement);
  private readonly journal = byId('plugins-journal', HTMLElement);
  private readonly revive: (id: string) => void;
  private snapshot: PluginsSnapshot | undefined;

  constructor(port: { revive(id: string): void; exportDiagnostics(): void }) {
    this.revive = port.revive;
    byId('plugins-close', HTMLButtonElement).addEventListener('click', () => this.dialog.close());
    byId('plugins-export', HTMLButtonElement).addEventListener('click', () => port.exportDiagnostics());
  }

  open(): void {
    if (this.dialog.open) return;
    this.dialog.showModal();
    this.render();
  }

  sync(snapshot: PluginsSnapshot): void {
    this.snapshot = snapshot;
    // Закрытое окно не перерисовывается: журнал меняется на каждое действие плагинов.
    if (this.dialog.open) this.render();
  }

  private render(): void {
    if (!this.snapshot) return;
    const rows = [...this.snapshot.plugins].sort((a, b) => ORDER[a.state] - ORDER[b.state] || a.id.localeCompare(b.id));
    this.list.replaceChildren(...rows.map((row) => this.row(row)));
    this.journal.replaceChildren(
      ...this.snapshot.journal.slice(-JOURNAL_LINES).map((line) => {
        const item = el('li', `journal-${line.level}`, `${new Date(line.at).toLocaleTimeString('ru')} ${line.subject}: ${line.text}`);
        return item;
      }),
    );
  }

  private row(row: PluginRow): HTMLElement {
    const item = el('li', 'plugin-row');
    item.dataset.plugin = row.id;
    item.dataset.state = row.state;
    item.append(el('strong', '', row.id), el('span', 'plugin-version', row.version ?? ''), el('span', 'plugin-state', STATES[row.state]));
    if (row.reason !== undefined && row.state !== 'active') item.append(el('span', 'plugin-reason', row.reason));
    if (row.state === 'stopped' && row.revivable) item.append(button('Включить снова', () => this.revive(row.id)));
    return item;
  }
}
