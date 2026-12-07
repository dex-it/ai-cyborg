// Виды плагинов во фреймах: фрейм живёт, пока плагин включён и не снят, и переживает смену вкладки и перезапуск хоста.
// Фреймы не переносятся по DOM (перенос перезагружает документ): порядок задаёт стиль `order`, скрытие - атрибут `hidden`.

import { button, el } from './dom.ts';
import type { ViewSlot } from './layout.ts';

export interface FramesPort {
  setViewVisible(id: string, view: string, visible: boolean): Promise<void>;
  revive(id: string): void;
}

export interface Place {
  readonly root: HTMLElement;
  readonly slots: readonly ViewSlot[];
}

interface Box {
  readonly figure: HTMLElement;
  readonly root: HTMLElement;
  readonly slot: ViewSlot;
  readonly update: (slot: ViewSlot) => void;
  /** Что ядру сказано о видимости. */
  told: boolean;
}

export class Frames {
  private readonly boxes = new Map<string, Box>();
  private readonly port: FramesPort;

  constructor(port: FramesPort) {
    this.port = port;
  }

  sync(places: readonly Place[]): void {
    const wanted = new Map(places.flatMap(({ root, slots }) => slots.map((slot, index) => [slot.key, { slot, root, index }] as const)));
    for (const [key, box] of this.boxes) {
      const next = wanted.get(key);
      if (next && next.root === box.root && (next.slot.mode === 'placeholder') === (box.slot.mode === 'placeholder') && next.slot.entry.url === box.slot.entry.url) continue;
      if (box.told) this.tell(box.slot, false);
      box.figure.remove();
      this.boxes.delete(key);
    }
    for (const [key, { slot, root, index }] of wanted) {
      let box = this.boxes.get(key);
      if (!box) {
        box = slot.mode === 'placeholder' ? this.placeholder(slot, root) : this.frame(slot, root);
        this.boxes.set(key, box);
        root.append(box.figure);
      }
      box.figure.style.order = String(index);
      box.update(slot);
    }
  }

  /** `hidden` - ключи видов, спрятанных вкладкой или закрытой панелью; ядро узнаёт о перемене видимости. */
  show(hidden: ReadonlySet<string>): void {
    for (const [key, box] of this.boxes) {
      const visible = !hidden.has(key);
      box.figure.hidden = !visible;
      if (box.told === visible) continue;
      box.told = visible;
      this.tell(box.slot, visible);
    }
  }

  private tell(slot: ViewSlot, visible: boolean): void {
    void this.port.setViewVisible(slot.row.id, slot.entry.name, visible);
  }

  private figure(slot: ViewSlot): HTMLElement {
    const figure = el('figure', 'view');
    figure.dataset.plugin = slot.row.id;
    figure.dataset.view = slot.entry.name;
    return figure;
  }

  private frame(slot: ViewSlot, root: HTMLElement): Box {
    const figure = this.figure(slot);
    const frame = document.createElement('iframe');
    frame.src = slot.entry.url ?? '';
    // Без `allow` Chromium не спросит о микрофоне даже ядро; пускает или нет окно доступа, а не атрибут.
    frame.allow = 'microphone';
    frame.title = slot.title;
    const plaque = el('div', 'view-plaque', 'Перезапуск…');
    plaque.setAttribute('role', 'status');
    plaque.hidden = true;
    figure.append(frame, plaque);
    return {
      figure,
      root,
      slot,
      told: false,
      update: (next) => {
        plaque.hidden = next.mode !== 'restarting';
        frame.inert = next.mode === 'restarting';
      },
    };
  }

  private placeholder(slot: ViewSlot, root: HTMLElement): Box {
    const figure = this.figure(slot);
    figure.classList.add('view-placeholder');
    const reason = el('p', 'view-reason');
    const revive = button('Включить снова', () => this.port.revive(slot.row.id));
    figure.append(el('figcaption', '', slot.title), reason, revive);
    return {
      figure,
      root,
      slot,
      told: false,
      update: (next) => {
        reason.textContent = next.row.reason ?? 'Плагин не работает';
        revive.hidden = !next.row.revivable;
      },
    };
  }
}
