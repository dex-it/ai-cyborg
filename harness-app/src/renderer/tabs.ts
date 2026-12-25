// Полоса вкладок по образцу WAI-ARIA Tabs с ручной активацией (FR-10008): стрелки и Home/End двигают только фокус, выбирают Enter,
// пробел и клик (у кнопки это одно событие), Tab уводит в открытый вид.

import { el } from './dom.ts';

export interface Tab {
  readonly key: string;
  readonly title: string;
}

export class Tabs {
  private readonly strip: HTMLElement;
  private readonly buttons = new Map<string, HTMLButtonElement>();

  constructor(strip: HTMLElement, onSelect: (key: string) => void) {
    this.strip = strip;
    strip.addEventListener('click', (event) => {
      const key = event.target instanceof Element ? event.target.closest<HTMLElement>('[role="tab"]')?.dataset.key : undefined;
      if (key !== undefined) onSelect(key);
    });
    strip.addEventListener('keydown', (event) => {
      const keys = [...this.buttons.keys()];
      const at = keys.indexOf((event.target as HTMLElement).dataset.key ?? '');
      if (at === -1) return;
      const last = keys.length - 1;
      const to = { ArrowRight: at === last ? 0 : at + 1, ArrowLeft: at === 0 ? last : at - 1, Home: 0, End: last }[event.key];
      const key = to === undefined ? undefined : keys[to];
      if (key === undefined) return;
      event.preventDefault();
      this.buttons.get(key)?.focus();
    });
  }

  /** Кнопки не пересоздаются: перерисовка по каждому снимку роняла бы фокус. */
  sync(tabs: readonly Tab[], selected: string | undefined): void {
    for (const [key, node] of this.buttons) {
      if (tabs.some((t) => t.key === key)) continue;
      node.remove();
      this.buttons.delete(key);
    }
    let after: Element | null = null;
    for (const tab of tabs) {
      let node = this.buttons.get(tab.key);
      if (!node) {
        node = el('button', 'tab');
        node.type = 'button';
        node.setAttribute('role', 'tab');
        node.dataset.key = tab.key;
        this.buttons.set(tab.key, node);
      }
      node.textContent = tab.title;
      node.setAttribute('aria-selected', String(tab.key === selected));
      node.tabIndex = tab.key === selected ? 0 : -1;
      const expected: Element | null = after ? after.nextElementSibling : this.strip.firstElementChild;
      if (expected !== node) this.strip.insertBefore(node, expected);
      after = node;
    }
  }
}
