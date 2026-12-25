// Меню приложения. Пункты плагинов приходят снимком ядра; приложение решает, в каком верхнем меню они стоят.
// Ядро знает четыре меню (workspace, view, tools, window), у Cyborg их больше, поэтому «Проект», «Поиск», «Расширения»
// и «Кнопки» собираются по id плагина. Плагин вне таблицы остаётся в меню, которое назвал сам: его пункты не пропадают.

import type { MenuItemConstructorOptions } from 'electron';
import type { MenuName } from '@cyborg-harness/core';

export interface PluginMenuEntry {
  readonly pluginId: string;
  readonly id: string;
  readonly menu: MenuName;
  readonly title: string;
  readonly accelerator?: string;
  readonly enabled: boolean;
  readonly checked?: boolean;
}

export const SECTIONS = {
  project: 'projects',
  search: 'search',
  extensions: 'claude-extensions',
  buttons: 'command-buttons',
} as const;

export const DOCS_URL = 'https://dex-it.github.io/cyborg-plugins/';
export const HOTKEYS_URL = `${DOCS_URL}hotkeys/`;
export const ISSUES_URL = 'https://github.com/dex-it/ai-cyborg/issues';

export interface MenuModel {
  readonly platform: NodeJS.Platform;
  readonly appName: string;
  readonly home: string;
  readonly recent: readonly string[];
  readonly safeMode: boolean;
  readonly entries: readonly PluginMenuEntry[];
}

export interface MenuActions<E extends PluginMenuEntry = PluginMenuEntry> {
  create(): void;
  open(): void;
  openInNewWindow(): void;
  openRecent(file: string): void;
  quit(): void;
  toggleSafeMode(): void;
  showPlugins(): void;
  openSettingsDir(): void;
  openUrl(url: string): void;
  run(entry: E): void;
}

const separator: MenuItemConstructorOptions = { type: 'separator' };

/** Подпись пункта «Недавних»: домашний каталог - «~». */
export function recentLabel(file: string, home: string): string {
  return home && file.startsWith(`${home}/`) ? `~${file.slice(home.length)}` : file;
}

function joined(...groups: MenuItemConstructorOptions[][]): MenuItemConstructorOptions[] {
  return groups.filter((g) => g.length > 0).flatMap((g, i) => (i === 0 ? g : [separator, ...g]));
}

export function menuTemplate<E extends PluginMenuEntry>(model: Omit<MenuModel, 'entries'> & { readonly entries: readonly E[] }, actions: MenuActions<E>): MenuItemConstructorOptions[] {
  const mac = model.platform === 'darwin';
  const owned = new Set<string>(Object.values(SECTIONS));
  const item = (entry: E): MenuItemConstructorOptions => ({
    label: entry.title,
    enabled: entry.enabled,
    ...(entry.checked !== undefined && { type: 'checkbox' as const, checked: entry.checked }),
    ...(entry.accelerator !== undefined && { accelerator: entry.accelerator }),
    click: () => actions.run(entry),
  });
  const of = (plugin: string) => model.entries.filter((e) => e.pluginId === plugin).map(item);
  const rest = (menu: MenuName) => model.entries.filter((e) => e.menu === menu && !owned.has(e.pluginId)).map(item);
  const section = (label: string, plugin: string): MenuItemConstructorOptions[] => {
    const submenu = of(plugin);
    return submenu.length ? [{ label, submenu }] : [];
  };

  const quit: MenuItemConstructorOptions = { label: mac ? `Завершить ${model.appName}` : 'Выход', accelerator: 'CmdOrCtrl+Q', click: () => actions.quit() };
  const about: MenuItemConstructorOptions = { role: 'about', label: `О программе ${model.appName}` };
  const appMenu: MenuItemConstructorOptions = {
    label: model.appName,
    submenu: [
      about,
      separator,
      { role: 'services', label: 'Службы' },
      separator,
      { role: 'hide', label: `Скрыть ${model.appName}` },
      { role: 'hideOthers', label: 'Скрыть остальные' },
      { role: 'unhide', label: 'Показать все' },
      separator,
      quit,
    ],
  };
  const workspace: MenuItemConstructorOptions = {
    label: 'Воркспейс',
    submenu: joined(
      [
        { label: 'Создать…', click: () => actions.create() },
        { label: 'Открыть…', click: () => actions.open() },
        { label: 'Открыть в новом окне…', click: () => actions.openInNewWindow() },
        {
          label: 'Недавние',
          submenu: model.recent.length ? model.recent.map((file) => ({ label: recentLabel(file, model.home), click: () => actions.openRecent(file) })) : [{ label: 'Нет недавних', enabled: false }],
        },
      ],
      rest('workspace'),
      mac ? [] : [quit],
    ),
  };
  const edit: MenuItemConstructorOptions = {
    label: 'Правка',
    role: 'editMenu',
    submenu: [
      { role: 'undo', label: 'Отменить' },
      { role: 'redo', label: 'Повторить' },
      separator,
      { role: 'cut', label: 'Вырезать' },
      { role: 'copy', label: 'Копировать' },
      { role: 'paste', label: 'Вставить' },
      { role: 'selectAll', label: 'Выделить всё' },
    ],
  };
  // Без Reload и масштаба страницы: перезагрузка окна роняет вкладки живых сессий, а Cmd/Ctrl+0 занят шрифтом терминала.
  const view: MenuItemConstructorOptions = {
    label: 'Вид',
    submenu: joined(
      rest('view'),
      [{ role: 'togglefullscreen', label: 'Во весь экран' }],
      [
        { label: 'Плагины', click: () => actions.showPlugins() },
        { label: 'Открыть каталог настроек', click: () => actions.openSettingsDir() },
        { label: model.safeMode ? 'Выйти из безопасного режима' : 'Перезапустить в безопасном режиме', click: () => actions.toggleSafeMode() },
        { role: 'toggleDevTools', label: 'Инструменты разработчика' },
      ],
    ),
  };
  const tools = rest('tools');
  const window: MenuItemConstructorOptions = {
    label: 'Окно',
    role: 'windowMenu',
    submenu: joined(
      [{ role: 'minimize', label: 'Свернуть' }, ...(mac ? [{ role: 'zoom', label: 'Изменить масштаб окна' } as MenuItemConstructorOptions] : []), { role: 'close', label: 'Закрыть окно' }],
      rest('window'),
      mac ? [{ role: 'front', label: 'Все окна - на передний план' }] : [],
    ),
  };
  const help: MenuItemConstructorOptions = {
    label: 'Справка',
    role: 'help',
    submenu: joined(
      [
        { label: 'Документация плагинов', click: () => actions.openUrl(DOCS_URL) },
        { label: 'Клавиши', click: () => actions.openUrl(HOTKEYS_URL) },
        { label: 'Сообщить о проблеме', click: () => actions.openUrl(ISSUES_URL) },
      ],
      mac ? [] : [about],
    ),
  };
  return [
    ...(mac ? [appMenu] : []),
    workspace,
    ...section('Проект', SECTIONS.project),
    edit,
    view,
    ...section('Поиск', SECTIONS.search),
    ...section('Расширения', SECTIONS.extensions),
    ...section('Кнопки', SECTIONS.buttons),
    ...(tools.length ? [{ label: 'Инструменты', submenu: tools }] : []),
    window,
    help,
  ];
}

/** Строка меню для журнала приложения: по ней проверка окна видит, что пункты плагинов дошли до меню ОС. */
export function describeMenu(template: readonly MenuItemConstructorOptions[]): string {
  return template
    .map((top) => {
      const items = Array.isArray(top.submenu) ? top.submenu : [];
      return `${top.label ?? ''}: ${items.flatMap((i) => (i.label === undefined ? [] : [i.label])).join(', ')}`;
    })
    .join(' | ');
}
