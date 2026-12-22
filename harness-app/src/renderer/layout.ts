// Модель окна Cyborg: что стоит в каждой области. Место и порядок вида задаёт раскладка ядра (`Kernel.layout`);
// своё у приложения - три правила ниже, и ни одно не обязательно: без названного плагина окно собирается так же.

import type { LayoutRow, PluginRow } from '@cyborg-harness/electron/window';

/** Выбор проекта стоит над вкладками боковой панели, как в Cyborg: он задаёт, что показывают остальные. */
export const PINNED_VIEWS: ReadonlySet<string> = new Set(['projects/projects']);
/** Вкладка боковой панели, открытая при запуске. */
export const DEFAULT_SIDE = 'files/tree';
/** Подписи вкладок основной области: у её видов нет `title`. */
const STAGE_TITLES: Readonly<Record<string, string>> = { sessions: 'Сессии', viewer: 'Файлы' };

export type ViewMode = 'frame' | 'restarting' | 'placeholder';

export interface ViewSlot {
  /** `плагин/вид`. */
  readonly key: string;
  readonly row: PluginRow;
  readonly entry: LayoutRow;
  readonly mode: ViewMode;
  readonly title: string;
}

export interface ShellPlan {
  readonly pinned: readonly ViewSlot[];
  /** Боковая панель: по вкладке на вид. */
  readonly side: readonly ViewSlot[];
  readonly toolbar: readonly ViewSlot[];
  /** Основная область: виды плагинов с документами (сессии, файлы), виден один. */
  readonly stage: readonly ViewSlot[];
  /** Виды основной области без документов: полосы под рабочим местом. */
  readonly strip: readonly ViewSlot[];
  readonly popup: readonly ViewSlot[];
}

function viewSlots(plugins: readonly PluginRow[], layout: readonly LayoutRow[]): ViewSlot[] {
  const rows = new Map(plugins.map((p) => [p.id, p]));
  return layout.flatMap((entry) => {
    const row = rows.get(entry.pluginId);
    if (!row || entry.kind !== 'view' || entry.url === undefined) return [];
    const mode: ViewMode = entry.mark !== undefined || row.state === 'stopped' ? 'placeholder' : row.state === 'restarting' ? 'restarting' : 'frame';
    return [{ key: `${entry.pluginId}/${entry.name}`, row, entry, mode, title: entry.title ?? STAGE_TITLES[entry.pluginId] ?? entry.pluginId }];
  });
}

export function shellPlan(plugins: readonly PluginRow[], layout: readonly LayoutRow[]): ShellPlan {
  const slots = viewSlots(plugins, layout);
  const inArea = (area: LayoutRow['area']) => slots.filter((s) => s.entry.area === area);
  const withDocuments = new Set(layout.filter((e) => e.kind === 'document' && e.area === 'main').map((e) => e.pluginId));
  const sidebar = inArea('sidebar');
  const main = inArea('main');
  return {
    pinned: sidebar.filter((s) => PINNED_VIEWS.has(s.key)),
    side: sidebar.filter((s) => !PINNED_VIEWS.has(s.key)),
    toolbar: inArea('toolbar'),
    stage: main.filter((s) => withDocuments.has(s.row.id)),
    strip: main.filter((s) => !withDocuments.has(s.row.id)),
    popup: inArea('popup'),
  };
}

/** Выбранная вкладка: прежняя, пока она есть, иначе предпочтительная, иначе первая. */
export function pick(current: string | undefined, slots: readonly { readonly key: string }[], preferred?: string): string | undefined {
  const has = (key: string | undefined) => slots.some((s) => s.key === key);
  return has(current) ? current : has(preferred) ? preferred : slots[0]?.key;
}

export interface StageState {
  readonly current: string | undefined;
  /** Документы прошлого снимка: id -> плагин; `undefined` - снимка с готовым ядром ещё не было. */
  readonly documents: ReadonlyMap<string, string> | undefined;
}

export const EMPTY_STAGE: StageState = { current: undefined, documents: undefined };

/**
 * Что показать в основной области после нового снимка: открывшийся документ показывает вид своего плагина, а когда у показанного
 * плагина закрылся последний документ, окно возвращается к первому виду. Выбор человека иначе не меняется.
 */
export function nextStage(state: StageState, stage: readonly ViewSlot[], documents: readonly { readonly id: string; readonly pluginId: string }[], ready: boolean): StageState {
  const now = new Map(documents.map((d) => [d.id, d.pluginId]));
  const before = state.documents;
  const viewOf = (pluginId: string | undefined) => stage.find((s) => s.row.id === pluginId)?.key;
  let current = pick(state.current, stage);
  if (before) {
    const owner = stage.find((s) => s.key === current)?.row.id;
    const had = [...before.values()].includes(owner ?? '');
    if (had && ![...now.values()].includes(owner ?? '')) current = stage[0]?.key;
    const opened = documents.filter((d) => !before.has(d.id)).at(-1);
    current = viewOf(opened?.pluginId) ?? current;
  }
  return { current, documents: ready || before ? now : undefined };
}
