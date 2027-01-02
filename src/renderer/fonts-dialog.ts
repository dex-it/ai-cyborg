import { byId, el } from './dom';
import { FONT_AREAS, groupFamilies, isMonospace, loadFamily, panelStack, quoteFamily, saveFamily, terminalStack, type FontArea, type FontGroups } from './fonts';

declare global {
  interface Window {
    queryLocalFonts?(): Promise<{ family: string }[]>;
  }
}

const DEFAULT_LABEL: Record<FontArea, string> = {
  terminal: 'По умолчанию (JetBrains Mono)',
  tree: 'По умолчанию (шрифт системы)',
  sessions: 'По умолчанию (шрифт системы)',
};

async function installedFonts(): Promise<FontGroups> {
  const fonts = (await window.queryLocalFonts?.()) ?? [];
  const canvas = document.createElement('canvas').getContext('2d');
  return groupFamilies(
    fonts.map((font) => font.family),
    (family) => {
      if (!canvas) return false;
      canvas.font = `32px ${quoteFamily(family)}, sans-serif`;
      return isMonospace((text) => canvas.measureText(text).width);
    },
  );
}

function group(label: string, families: string[]): HTMLElement {
  const node = el('optgroup') as HTMLOptGroupElement;
  node.label = label;
  node.append(...families.map((family) => new Option(family, family)));
  return node;
}

/** Окно «Шрифты»: выбор применяется и запоминается сразу. */
export class FontsDialog {
  private readonly dialog = byId<HTMLDialogElement>('fonts-dialog');
  private readonly error = byId('fonts-error');

  constructor(private readonly apply: (area: FontArea, family: string) => void) {
    for (const area of FONT_AREAS) this.select(area).addEventListener('change', () => this.choose(area, this.select(area).value));
    byId('fonts-reset').addEventListener('click', () => {
      for (const area of FONT_AREAS) {
        this.select(area).value = '';
        this.choose(area, '');
      }
    });
  }

  async open(): Promise<void> {
    if (this.dialog.open) return;
    this.error.hidden = true;
    this.render(groupFamilies([], () => false), false);
    this.dialog.showModal();
    try {
      this.render(await installedFonts(), true);
    } catch {
      this.error.textContent = 'Список шрифтов системы не прочитан, доступен только вложенный JetBrains Mono.';
      this.error.hidden = false;
    }
  }

  private select(area: FontArea): HTMLSelectElement {
    return byId<HTMLSelectElement>(`fonts-${area}`);
  }

  private choose(area: FontArea, family: string): void {
    saveFamily(area, family);
    this.apply(area, family);
    this.sample(area, family);
  }

  private sample(area: FontArea, family: string): void {
    byId(`fonts-${area}-sample`).style.fontFamily = area === 'terminal' ? terminalStack(family) : panelStack(family);
  }

  private render({ mono, other }: FontGroups, complete: boolean): void {
    for (const area of FONT_AREAS) {
      const select = this.select(area);
      const family = loadFamily(area);
      select.replaceChildren(new Option(DEFAULT_LABEL[area], ''), group('Моноширинные', mono));
      if (area !== 'terminal' && other.length) select.append(group('Остальные', other));
      if (family && ![...select.options].some((option) => option.value === family)) {
        select.append(new Option(complete ? `${family} (не установлен)` : family, family));
      }
      select.value = family;
      this.sample(area, family);
    }
  }
}
