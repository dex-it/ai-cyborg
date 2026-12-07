import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { LayoutRow, PluginRow } from '@cyborg-harness/electron/window';
import { EMPTY_STAGE, nextStage, pick, shellPlan } from '../src/renderer/layout.ts';

const plugin = (id: string, state: PluginRow['state'] = 'active') => ({ id, state, revivable: false, unloaded: false, commands: [], permissions: [] }) as PluginRow;
const view = (pluginId: string, name: string, area: string, extra: Record<string, unknown> = {}) => ({ kind: 'view', pluginId, name, area, order: 1, url: `cyborg-plugin://${pluginId}/${name}`, ...extra }) as unknown as LayoutRow;
const documentType = (pluginId: string) => ({ kind: 'document', pluginId, name: 'doc', area: 'main', order: 1 }) as unknown as LayoutRow;

const plugins = ['projects', 'sessions', 'viewer', 'files', 'buttons', 'trackers'].map((id) => plugin(id));
const layout = [
  view('projects', 'projects', 'sidebar', { title: 'Проекты' }),
  view('files', 'tree', 'sidebar', { title: 'Дерево' }),
  view('sessions', 'main', 'main'),
  view('viewer', 'main', 'main'),
  view('buttons', 'strip', 'main'),
  view('trackers', 'status', 'toolbar', { title: 'Статус' }),
  view('trackers', 'card', 'modal'),
  documentType('sessions'),
  documentType('viewer'),
];
const keys = (list: readonly { key: string }[]) => list.map((s) => s.key);

test('области окна: выбор проекта отдельно, виды с документами - вкладки основной области, остальные - полосы', () => {
  const plan = shellPlan(plugins, layout);
  assert.deepEqual(keys(plan.pinned), ['projects/projects']);
  assert.deepEqual(keys(plan.side), ['files/tree']);
  assert.deepEqual(keys(plan.stage), ['sessions/main', 'viewer/main']);
  assert.deepEqual(keys(plan.strip), ['buttons/strip']);
  assert.deepEqual(keys(plan.toolbar), ['trackers/status']);
  assert.deepEqual(plan.stage.map((s) => s.title), ['Сессии', 'Файлы']);
});

test('выключенный плагин остаётся на месте заглушкой', () => {
  const plan = shellPlan([plugin('files', 'stopped')], layout);
  assert.deepEqual(plan.side.map((s) => s.mode), ['placeholder']);
});

test('выбор вкладки: прежняя, предпочтительная, первая', () => {
  const slots = [{ key: 'a' }, { key: 'b' }];
  assert.equal(pick('b', slots, 'a'), 'b');
  assert.equal(pick('gone', slots, 'b'), 'b');
  assert.equal(pick(undefined, slots, 'gone'), 'a');
  assert.equal(pick(undefined, []), undefined);
});

test('основная область: открывшийся документ показывает свой вид, закрытие последнего возвращает к первому', () => {
  const { stage } = shellPlan(plugins, layout);
  const session = { id: 's1', pluginId: 'sessions' };
  const file = { id: 'f1', pluginId: 'viewer' };
  // Восстановленные при запуске документы выбор не меняют.
  let state = nextStage(EMPTY_STAGE, stage, [session, file], true);
  assert.equal(state.current, 'sessions/main');
  state = nextStage(state, stage, [session, file, { id: 'f2', pluginId: 'viewer' }], true);
  assert.equal(state.current, 'viewer/main');
  state = nextStage(state, stage, [session, file], true);
  assert.equal(state.current, 'viewer/main', 'остался файл: вид не меняется');
  state = nextStage(state, stage, [session], true);
  assert.equal(state.current, 'sessions/main');
});

test('пока ядро не готово, документы не запоминаются', () => {
  const { stage } = shellPlan(plugins, layout);
  const state = nextStage(EMPTY_STAGE, stage, [], false);
  assert.equal(state.documents, undefined);
  assert.equal(nextStage(state, stage, [{ id: 'f1', pluginId: 'viewer' }], true).current, 'sessions/main');
});
