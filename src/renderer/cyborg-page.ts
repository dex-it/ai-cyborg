import { CYBORG_MODELS, CYBORG_MODEL_NAMES, type CyborgModel, type CyborgTab } from '../shared/cyborg';
import { byId } from './dom';
import { ipcErrorText } from './ipc-error';

export interface CyborgPageApi {
  cyborgEnable(on: boolean): Promise<void>;
  cyborgModel(model: CyborgModel): Promise<void>;
  openCyborg(): void;
}

/** Раздел «Сессия Cyborg»: включение и модель - те же, что в её окне; разговор и карточки остаются там. */
export class CyborgPage {
  private readonly enabled = byId<HTMLInputElement>('cyborg-page-enabled');
  private readonly model = byId<HTMLSelectElement>('cyborg-page-model');
  private readonly error = byId('cyborg-page-error');
  private tab: CyborgTab | null = null;

  constructor(private readonly api: CyborgPageApi) {
    this.model.append(...CYBORG_MODELS.map((name) => new Option(CYBORG_MODEL_NAMES[name], name)));
    this.enabled.addEventListener('change', () => void this.run(() => this.api.cyborgEnable(this.enabled.checked)));
    this.model.addEventListener('change', () => void this.run(() => this.api.cyborgModel(this.model.value as CyborgModel)));
    byId('cyborg-page-open').addEventListener('click', () => this.api.openCyborg());
    this.update(null);
  }

  show(): void {
    this.fail('');
  }

  hide(): void {}

  /** Состояние из главного процесса; null - воркспейс не открыт. */
  update(tab: CyborgTab | null): void {
    this.tab = tab;
    byId('cyborg-page-controls').hidden = !tab;
    byId('cyborg-page-state').textContent = tab ? `Состояние: ${tab.state}` : 'Воркспейс не открыт: сессия Cyborg включается в открытом воркспейсе.';
    if (!tab) return;
    this.enabled.checked = tab.enabled;
    this.model.value = tab.model;
  }

  private async run(action: () => Promise<void>): Promise<void> {
    this.fail('');
    try {
      await action();
    } catch (error) {
      this.update(this.tab);
      this.fail(ipcErrorText(error));
    }
  }

  private fail(text: string): void {
    this.error.textContent = text;
    this.error.hidden = !text;
  }
}
