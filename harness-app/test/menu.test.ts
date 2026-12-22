import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { MenuItemConstructorOptions } from 'electron';
import { describeMenu, menuTemplate, type MenuActions, type PluginMenuEntry } from '../src/main/menu.ts';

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
