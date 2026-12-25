import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import type { MenuItemConstructorOptions } from 'electron';
import { describeMenu, DOCS_URL, HOTKEYS_URL, ISSUES_URL, menuTemplate, recentLabel, type MenuActions, type PluginMenuEntry } from '../src/main/menu.ts';

const entry = (pluginId: string, menu: PluginMenuEntry['menu'], title: string, extra: Partial<PluginMenuEntry> = {}): PluginMenuEntry => ({ pluginId, id: title, menu, title, enabled: true, ...extra });

const ran: string[] = [];
const actions: MenuActions = {
  create: () => ran.push('create'),
  open: () => ran.push('open'),
  openInNewWindow: () => ran.push('new-window'),
  openRecent: (file) => ran.push(`recent ${file}`),
  quit: () => ran.push('quit'),
  toggleSafeMode: () => ran.push('safe'),
  showPlugins: () => ran.push('plugins'),
  openSettingsDir: () => ran.push('settings'),
  openUrl: (url) => ran.push(url),
  run: (e) => ran.push(`${e.pluginId}/${e.id}`),
};

const build = (entries: PluginMenuEntry[], platform: NodeJS.Platform = 'linux') =>
  menuTemplate({ platform, appName: 'App', home: '/home/u', recent: ['/home/u/a.json', '/srv/b.json'], safeMode: false, entries }, actions);
const submenu = (template: MenuItemConstructorOptions[], label: string) => template.find((m) => m.label === label)?.submenu as MenuItemConstructorOptions[] | undefined;
const labels = (items: MenuItemConstructorOptions[] | undefined) => (items ?? []).flatMap((i) => (i.label === undefined ? [] : [i.label]));

const delivery = [
  entry('projects', 'workspace', 'Новый проект…'),
  entry('remote-sessions', 'workspace', 'Вход Claude на хостах…'),
  entry('search', 'tools', 'Найти файл…', { accelerator: 'CmdOrCtrl+P', enabled: false }),
  entry('session-notifications', 'view', 'Уведомления', { checked: true }),
  entry('claude-extensions', 'tools', 'Магазины…'),
  entry('command-buttons', 'workspace', 'Кнопки команд…'),
];

test('верхние меню: пункты плагинов расходятся по разделам Cyborg', () => {
  const template = build(delivery);
  assert.deepEqual(template.map((m) => m.label), ['Воркспейс', 'Проект', 'Правка', 'Вид', 'Поиск', 'Расширения', 'Кнопки', 'Окно', 'Справка']);
  assert.deepEqual(labels(submenu(template, 'Проект')), ['Новый проект…']);
  assert.deepEqual(labels(submenu(template, 'Расширения')), ['Магазины…']);
  assert.deepEqual(labels(submenu(template, 'Кнопки')), ['Кнопки команд…']);
  assert.deepEqual(labels(submenu(template, 'Воркспейс')), ['Создать…', 'Открыть…', 'Открыть в новом окне…', 'Недавние', 'Вход Claude на хостах…', 'Выход']);
  assert.ok(labels(submenu(template, 'Вид')).includes('Уведомления'));
});

test('раздела без пунктов нет, незнакомый плагин остаётся в названном им меню', () => {
  const template = build([entry('someone', 'tools', 'Своё')]);
  assert.deepEqual(template.map((m) => m.label), ['Воркспейс', 'Правка', 'Вид', 'Инструменты', 'Окно', 'Справка']);
  assert.deepEqual(labels(submenu(template, 'Инструменты')), ['Своё']);
});

test('состояние, сочетание и нажатие пункта плагина', () => {
  const template = build(delivery);
  const search = submenu(template, 'Поиск')?.[0];
  assert.equal(search?.enabled, false);
  assert.equal(search?.accelerator, 'CmdOrCtrl+P');
  const toggle = submenu(template, 'Вид')?.[0];
  assert.deepEqual([toggle?.type, toggle?.checked], ['checkbox', true]);
  ran.length = 0;
  (submenu(template, 'Проект')?.[0] as { click: () => void }).click();
  assert.deepEqual(ran, ['projects/Новый проект…']);
});

test('macOS: меню приложения с выходом, в «Воркспейсе» выхода нет', () => {
  const template = build([], 'darwin');
  assert.equal(template[0]?.label, 'App');
  assert.ok(labels(submenu(template, 'App')).includes('Завершить App'));
  assert.ok(!labels(submenu(template, 'Воркспейс')).includes('Выход'));
});

test('нет перезагрузки и масштаба страницы; «Недавние» с «~»', () => {
  for (const platform of ['darwin', 'linux'] as const) {
    const roles = JSON.stringify(build(delivery, platform)).toLowerCase();
    for (const role of ['reload', 'forcereload', 'zoomin', 'zoomout', 'resetzoom']) assert.ok(!roles.includes(`"role":"${role}"`), role);
  }
  const recent = submenu(build([]), 'Воркспейс')?.find((i) => i.label === 'Недавние')?.submenu as MenuItemConstructorOptions[];
  assert.deepEqual(labels(recent), ['~/a.json', '/srv/b.json']);
  assert.match(describeMenu(build(delivery)), /Проект: Новый проект… \| .*Поиск: Найти файл…/);
});

// Ниже - проверки меню прежнего приложения (test/menu.test.ts в корне репозитория) на шаблоне этого приложения:
// утверждения те же. Пункты проекта, поиска, расширений и кнопок здесь приходят от плагинов и стоят своими разделами.

const roles = (items: MenuItemConstructorOptions[]): string[] =>
  items.flatMap((item) => [...(item.role ? [String(item.role)] : []), ...(Array.isArray(item.submenu) ? roles(item.submenu) : [])]);
const full = (platform: NodeJS.Platform, over: Partial<MenuActions> = {}, recent: string[] = []) =>
  menuTemplate({ platform, appName: 'Cyborg Harness', home: '/home/u', recent, safeMode: false, entries: delivery }, { ...actions, ...over });
const itemsOf = (item: MenuItemConstructorOptions | undefined) => (item?.submenu ?? []) as MenuItemConstructorOptions[];

for (const platform of ['darwin', 'linux'] as const) {
  test(`${platform}: нет перезагрузки интерфейса и масштаба страницы`, () => {
    const present = roles(full(platform)).map((r) => r.toLowerCase());
    for (const forbidden of ['reload', 'forcereload', 'zoomin', 'zoomout', 'resetzoom']) assert.ok(!present.includes(forbidden), `в меню есть ${forbidden}`);
  });

  test(`${platform}: правка и окно на месте`, () => {
    const present = roles(full(platform));
    assert.ok(present.includes('editMenu'));
    assert.ok(present.includes('windowMenu'));
    for (const role of ['undo', 'redo', 'cut', 'copy', 'paste', 'selectAll', 'minimize', 'close']) assert.ok(present.includes(role), `нет роли ${role}`);
  });

  test(`${platform}: подписи меню по-русски, ни один пункт не остаётся с английской подписью роли`, () => {
    const unlabeled = (items: MenuItemConstructorOptions[]): string[] =>
      items.flatMap((item) => [
        ...(item.type !== 'separator' && !item.label ? [String(item.role)] : []),
        ...(item.label && /[A-Za-z]/.test(item.label.replace('Cyborg Harness', '').replace('MCP', '').replace('Claude', '')) ? [item.label] : []),
        ...(Array.isArray(item.submenu) ? unlabeled(item.submenu) : []),
      ]);
    assert.deepEqual(unlabeled(full(platform)), []);
  });

  test(`${platform}: «Воркспейс» - создать, открыть и недавние, затем пункты плагинов; вне macOS последним выход`, () => {
    const found = itemsOf(full(platform).find((m) => m.label === 'Воркспейс')).filter((item) => item.type !== 'separator').map((item) => item.label);
    const expected = ['Создать…', 'Открыть…', 'Открыть в новом окне…', 'Недавние', 'Вход Claude на хостах…'];
    assert.deepEqual(found, platform === 'darwin' ? expected : [...expected, 'Выход']);
  });

  test(`${platform}: разделы в порядке платформы, у каждого раздела свои пункты без повторов`, () => {
    const menu = full(platform);
    const tail = ['Воркспейс', 'Проект', 'Правка', 'Вид', 'Поиск', 'Расширения', 'Кнопки', 'Окно', 'Справка'];
    assert.deepEqual(menu.map((item) => item.label), platform === 'darwin' ? ['Cyborg Harness', ...tail] : tail);
    const closes = roles(menu).filter((role) => role === 'close');
    assert.equal(closes.length, 1, '«Закрыть окно» - один пункт');
    assert.equal(roles(menu).filter((role) => role === 'about').length, 1, '«О программе» - один пункт');
  });
}

test('выход - последний пункт первого раздела с Cmd/Ctrl+Q, вызывает переданную функцию, а не роль quit', () => {
  for (const [platform, label] of [['darwin', 'Завершить Cyborg Harness'], ['linux', 'Выход']] as const) {
    let calls = 0;
    const items = itemsOf(full(platform, { quit: () => calls++ })[0]);
    const quit = items.at(-1);
    assert.equal(quit?.accelerator, 'CmdOrCtrl+Q', `${platform}: нет пункта выхода`);
    assert.ok(quit);
    assert.equal(quit.label, label);
    assert.equal(quit.role, undefined);
    (quit.click as () => void)();
    assert.equal(calls, 1);
  }
});

test('«О программе» - в меню приложения на macOS и в «Справке» на Linux', () => {
  const helpRoles = (platform: NodeJS.Platform) => roles(itemsOf(full(platform).find((item) => item.label === 'Справка')));
  assert.ok(!helpRoles('darwin').includes('about'));
  assert.ok(roles(itemsOf(full('darwin')[0])).includes('about'));
  assert.ok(helpRoles('linux').includes('about'));
});

test('«Справка» открывает документацию, клавиши и трекер проблем', () => {
  const opened: string[] = [];
  const help = itemsOf(full('linux', { openUrl: (url) => opened.push(url) }).find((item) => item.label === 'Справка'));
  for (const item of help) if (!item.role) (item.click as (() => void) | undefined)?.();
  assert.deepEqual(opened, [DOCS_URL, HOTKEYS_URL, ISSUES_URL]);
});

test('адреса справки совпадают с адресом сайта плагинов и репозитория из site/site.config.mjs', () => {
  const config = readFileSync(join(import.meta.dirname, '..', '..', 'site', 'site.config.mjs'), 'utf8');
  const owner = /OWNER = '([^']+)'/.exec(config)?.[1];
  const repo = /REPO_NAME = '([^']+)'/.exec(config)?.[1];
  assert.equal(DOCS_URL, `https://${owner}.github.io/cyborg-plugins/`);
  assert.equal(ISSUES_URL, `https://github.com/${owner}/${repo}/issues`);
  // Сама страница (docs/guide/hotkeys.md) лежит в cyborg-plugins, а CI берёт его по закреплённой ревизии старше неё.
  assert.equal(HOTKEYS_URL, `https://${owner}.github.io/cyborg-plugins/hotkeys/`);
});

test('клики вызывают переданные функции, «Недавние» отдают путь', () => {
  const template = full('linux', {}, ['/home/u/a.cyborg.json', '/srv/b.json']);
  const items = [...itemsOf(template.find((m) => m.label === 'Воркспейс')), ...itemsOf(template.find((m) => m.label === 'Проект'))];
  ran.length = 0;
  for (const item of items) (item.click as (() => void) | undefined)?.();
  const recent = itemsOf(items.find((item) => item.label === 'Недавние'));
  assert.deepEqual(recent.map((item) => item.label), ['~/a.cyborg.json', '/srv/b.json']);
  (recent[1]?.click as () => void)();
  assert.deepEqual(ran, ['create', 'open', 'new-window', 'remote-sessions/Вход Claude на хостах…', 'quit', 'projects/Новый проект…', 'recent /srv/b.json']);
});

test('пустые «Недавние» - один недоступный пункт «Нет недавних»', () => {
  const recent = itemsOf(itemsOf(full('linux').find((m) => m.label === 'Воркспейс')).find((item) => item.label === 'Недавние'));
  assert.deepEqual(recent.map((item) => [item.label, item.enabled]), [['Нет недавних', false]]);
});

test('подпись недавнего: домашний каталог - «~»', () => {
  assert.equal(recentLabel('/home/u/a.cyborg.json', '/home/u'), '~/a.cyborg.json');
  assert.equal(recentLabel('/srv/a.cyborg.json', '/home/u'), '/srv/a.cyborg.json');
});

test('шаблон меню не зависит от слоя хранения', () => {
  assert.ok(!/from '\.\/workspace-files/.test(readFileSync(join(import.meta.dirname, '..', 'src', 'main', 'menu.ts'), 'utf8')));
});

test('«Вид» открывает каталог настроек приложения', () => {
  ran.length = 0;
  const view = itemsOf(full('linux').find((item) => item.label === 'Вид'));
  (view.find((item) => item.label === 'Открыть каталог настроек')?.click as () => void)();
  assert.deepEqual(ran, ['settings']);
});
