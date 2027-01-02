import { parseFamily } from '../shared/font-family';
import { readPref, writePref } from './prefs';

/** Вложен в приложение (assets/fonts): IDE JetBrains держат его внутри себя, и в системе его обычно нет. */
export const BUNDLED_FONT = 'JetBrains Mono';
const DEFAULT_MONO = "'JetBrains Mono', 'SF Mono', Menlo, 'DejaVu Sans Mono', 'Ubuntu Mono', monospace";

/** terminal - консоль Claude Code, tree - дерево файлов, sessions - список прошлых сессий и вкладки сессий. */
export const FONT_AREAS = ['terminal', 'tree', 'sessions'] as const;
export type FontArea = (typeof FONT_AREAS)[number];

// Хранилище окна бывает недоступно: выбор тогда действует до закрытия окна.
const chosen = new Map<FontArea, string>();

export const loadFamily = (area: FontArea): string => chosen.get(area) ?? parseFamily(readPref(`cyborg.font.${area}`));

export function saveFamily(area: FontArea, family: string): void {
  chosen.set(area, family);
  writePref(`cyborg.font.${area}`, family);
}

export const quoteFamily = (family: string): string => `"${family.replace(/["\\]/g, '\\$&')}"`;

/** Стек по умолчанию остаётся запасным: выбранный шрифт могли удалить из системы. */
export const terminalStack = (family: string): string => (family ? `${quoteFamily(family)}, ${DEFAULT_MONO}` : DEFAULT_MONO);

export const panelStack = (family: string): string => (family ? `${quoteFamily(family)}, system-ui, sans-serif` : '');

/** xterm раскладывает текст по клеткам одной ширины: пропорциональный шрифт консоли не годится. */
export function isMonospace(width: (text: string) => number): boolean {
  const cell = width('M');
  return cell > 0 && ['i', 'W', '.', '0'].every((text) => Math.abs(width(text) - cell) < 0.01);
}

export interface FontGroups {
  mono: string[];
  other: string[];
}

export function groupFamilies(installed: readonly string[], mono: (family: string) => boolean): FontGroups {
  const groups: FontGroups = { mono: [BUNDLED_FONT], other: [] };
  // С точки начинаются служебные шрифты macOS, по имени они не применяются.
  for (const family of new Set(installed)) {
    if (!family || family.startsWith('.') || family === BUNDLED_FONT) continue;
    (mono(family) ? groups.mono : groups.other).push(family);
  }
  groups.mono.sort((a, b) => a.localeCompare(b));
  groups.other.sort((a, b) => a.localeCompare(b));
  return groups;
}

/** xterm меряет клетку один раз: до загрузки вложенного шрифта он намерил бы её по запасному. */
export async function bundledFontReady(): Promise<void> {
  const faces = ['', 'bold ', 'italic ', 'italic bold '].map((style) => document.fonts.load(`${style}13px ${quoteFamily(BUNDLED_FONT)}`));
  await Promise.allSettled(faces);
}
