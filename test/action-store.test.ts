import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { ActionStore, actionsFileOf, GLOBAL_ACTIONS_FILE, type ActionStoreDeps } from '../src/main/action-store';
import { resolveActions, splitLayer } from '../src/main/action-layers';
import { CommandStore } from '../src/main/command-store';
import { ProjectStore } from '../src/main/projects';
import type { ActionEntry } from '../src/shared/actions';

const dirs: string[] = [];
after(() => dirs.forEach((d) => fs.rmSync(d, { recursive: true, force: true })));

function rig(over: Partial<ActionStoreDeps> = {}) {
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'cyborg-action-store-'));
  dirs.push(userData);
  const ws = path.join(userData, 'team.cyborg.json');
  const projects = new ProjectStore(ws);
  const commands = new CommandStore(path.join(userData, 'commands.json'));
  const store = new ActionStore({ userData, workspaceFile: () => ws, commands, projects, ...over });
  return { userData, ws, own: actionsFileOf(ws), globalOwn: path.join(userData, GLOBAL_ACTIONS_FILE), projects, commands, store };
}

const WORKSPACE: ActionEntry[] = [
  { place: 'bar', label: 'Сборка', text: 'собери проект', submit: true },
  { place: 'bar', label: 'Тесты', kind: 'console', mode: 'background', text: 'npm test' },
  { place: 'tree', label: 'Тест файла', kind: 'console', mode: 'terminal', text: 'npx tsx --test {path}', applies: 'file', mask: '*.test.ts', gesture: 'alt+left' },
  { place: 'tree', label: 'Объясни', text: 'объясни {rel}', submit: true },
];

const records = (store: ActionStore) =>
  resolveActions(store.load(), false).records.filter((r) => r.from !== 'builtin').map((r) => `${r.place}:${r.label}:${r.kind}:${r.text}:${r.mode ?? ''}:${r.gesture ?? ''}:${r.mask ?? ''}`);

const NEW_RECORDS = ['bar:Сборка:agent:собери проект:::', 'bar:Тесты:console:npm test:background::', 'tree:Тест файла:console:npx tsx --test {path}:terminal:alt+left:*.test.ts', 'tree:Объясни:agent:объясни {rel}:::'];

describe('хранилище слоёв действий: свои файлы', () => {
  it('свой файл слоя - рядом с файлом воркспейса с концом «.actions.json», у прежнего projects.json - projects.actions.json', () => {
    assert.equal(actionsFileOf('/w/foo.cyborg.json'), '/w/foo.cyborg.actions.json');
    assert.equal(actionsFileOf('/u/projects.json'), '/u/projects.actions.json');
    assert.equal(actionsFileOf('/w/team'), '/w/team.actions.json');
    assert.equal(GLOBAL_ACTIONS_FILE, 'actions.json');
  });

  it('load отдаёт оба файла каждого слоя; без файлов действий поля пустые и без замечаний', () => {
    const { store, commands, projects } = rig();
    commands.saveCommands([{ label: 'Общая', text: 'общая' }]);
    projects.saveCommands([{ label: 'Своя', text: 'своя' }]);
    assert.deepEqual(store.load(), { global: [{ label: 'Общая', text: 'общая' }], workspace: [{ label: 'Своя', text: 'своя' }], globalActions: undefined, workspaceActions: undefined });
  });

  it('файл действий без записей не создаётся; существующий и ставший пустым пишется { version: 1, entries: [] }', () => {
    const { store, own } = rig();
    store.saveLayer('workspace', splitLayer(WORKSPACE.slice(0, 1), []));
    assert.equal(fs.existsSync(own), false);
    store.saveLayer('workspace', splitLayer(WORKSPACE, []));
    assert.ok(fs.existsSync(own));
    store.saveLayer('workspace', splitLayer(WORKSPACE.slice(0, 1), []));
    assert.deepEqual(JSON.parse(fs.readFileSync(own, 'utf8')), { version: 1, entries: [] });
  });

  it('общий слой: записи дерева и консольные - в userData/actions.json, записи полосы вида agent - в commands.json', () => {
    const { store, globalOwn, commands } = rig();
    store.saveLayer('global', splitLayer(WORKSPACE, []));
    assert.deepEqual(commands.read().raw, [{ label: 'Сборка', text: 'собери проект', submit: true }]);
    const file = JSON.parse(fs.readFileSync(globalOwn, 'utf8'));
    assert.equal(file.version, 1);
    assert.deepEqual(file.entries.map((e: ActionEntry) => e.label), ['Тесты', 'Тест файла', 'Объясни']);
    assert.deepEqual(records(store), NEW_RECORDS);
  });

  it('ST-22008 AC-3: новая версия сохраняет проекты - записи дерева и консольные записи воркспейса не потеряны', () => {
    const { store, projects } = rig();
    store.saveLayer('workspace', splitLayer(WORKSPACE, []));
    assert.deepEqual(records(store), NEW_RECORDS);
    const state = projects.load();
    projects.save({ ...state, projects: [{ id: 'p', name: 'P', description: '', repos: ['/r'], trackers: { github: false, gitlab: false } }] });
    projects.save(projects.load());
    assert.deepEqual(records(store), NEW_RECORDS);
    assert.equal(projects.load().projects.length, 1);
  });

  it('ST-22008 AC-5: в массивах кнопок обоих слоёв нет полей kind, mode, place, applies, mask, gesture, after и нет записей дерева и консольных', () => {
    const { store, ws, commands } = rig();
    store.saveLayer('global', splitLayer(WORKSPACE, []));
    store.saveLayer('workspace', splitLayer([...WORKSPACE, { place: 'bar', label: 'Тесты', mode: 'terminal' } as ActionEntry].slice(1), resolveActions(store.load(), false).records));
    const known = ['label', 'text', 'submit', 'hotkey', 'description', 'disabled'];
    const arrays = [commands.read().raw, JSON.parse(fs.readFileSync(ws, 'utf8')).commands] as Record<string, unknown>[][];
    for (const array of arrays) {
      assert.ok(Array.isArray(array));
      for (const entry of array) assert.deepEqual(Object.keys(entry).filter((k) => !known.includes(k)), [], JSON.stringify(entry));
      assert.deepEqual(array.map((e) => e.label).filter((l) => l !== 'Сборка'), []);
    }
  });
});

describe('запись пары файлов слоя и сверка с диском', () => {
  it('цель п.7.14: сбой записи commands возвращает свой файл к прежнему тексту, ошибка уходит наружу', () => {
    const base = rig();
    base.store.saveLayer('workspace', splitLayer(WORKSPACE, []));
    const before = fs.readFileSync(base.own, 'utf8');
    const store = new ActionStore({
      userData: base.userData,
      workspaceFile: () => base.ws,
      commands: base.commands,
      projects: { loadCommands: () => base.projects.loadCommands(), saveCommands: () => { throw new Error('диск полон'); } },
    });
    assert.throws(() => store.saveLayer('workspace', splitLayer(WORKSPACE.slice(1, 2), [])), /диск полон/);
    assert.equal(fs.readFileSync(base.own, 'utf8'), before);
    assert.deepEqual(records(base.store), NEW_RECORDS);
  });

  it('цель п.7.14: своего файла не было - после сбоя commands его снова нет', () => {
    const base = rig();
    const store = new ActionStore({ userData: base.userData, workspaceFile: () => base.ws, commands: base.commands, projects: { loadCommands: () => undefined, saveCommands: () => { throw new Error('нет прав'); } } });
    assert.throws(() => store.saveLayer('workspace', splitLayer(WORKSPACE, [])), /нет прав/);
    assert.equal(fs.existsSync(base.own), false);
  });

  it('цель п.7.14: порядок записи - свой файл, затем commands', () => {
    const order: string[] = [];
    const files = new Map<string, string>();
    const store = new ActionStore({
      userData: '/u',
      workspaceFile: () => '/w/team.cyborg.json',
      commands: { read: () => ({ raw: undefined }), saveCommands: () => order.push('commands.json') } as unknown as CommandStore,
      projects: { loadCommands: () => undefined, saveCommands: () => order.push('commands воркспейса') },
      fs: { read: (f) => files.get(f) ?? null, writeAtomic: (f, t) => (order.push(path.basename(f)), files.set(f, t)), remove: (f) => files.delete(f) },
    });
    store.saveLayer('workspace', splitLayer(WORKSPACE, []));
    store.saveLayer('global', splitLayer(WORKSPACE, []));
    assert.deepEqual(order, ['team.cyborg.actions.json', 'commands воркспейса', 'actions.json', 'commands.json']);
  });

  it('снимок слоя: изменился на диске любой из двух файлов - «Кнопки изменились на диске после открытия окна», ничего не записано', () => {
    const { store, own, projects } = rig();
    store.saveLayer('workspace', splitLayer(WORKSPACE, []));
    const snap = store.snapshot('workspace');
    fs.writeFileSync(own, fs.readFileSync(own, 'utf8') + ' ');
    assert.throws(() => store.saveLayer('workspace', splitLayer(WORKSPACE.slice(0, 1), []), snap), { message: 'Кнопки изменились на диске после открытия окна' });
    assert.deepEqual(records(store), NEW_RECORDS);
    const snap2 = store.snapshot('workspace');
    projects.saveCommands([{ label: 'Другая', text: 'другая' }]);
    assert.throws(() => store.saveLayer('workspace', splitLayer(WORKSPACE.slice(0, 1), []), snap2), { message: 'Кнопки изменились на диске после открытия окна' });
    store.saveLayer('workspace', splitLayer(WORKSPACE.slice(0, 1), []), store.snapshot('workspace'));
  });

  it('снимок не меняется от сохранения проектов: commands сверяется по значению поля, а не по тексту файла воркспейса', () => {
    const { store, projects } = rig();
    store.saveLayer('workspace', splitLayer(WORKSPACE, []));
    const snap = store.snapshot('workspace');
    projects.save({ projects: [], lastProjectId: 'x' });
    store.saveLayer('workspace', splitLayer(WORKSPACE, []), snap);
  });

  it('испорченный файл действий: замечание с копией, «Сохранить» отказывает и файл не трогает; версия не 1 - замечание без копии', () => {
    const { store, own, userData } = rig();
    fs.writeFileSync(own, '{ not json');
    const config = store.load();
    assert.match(config.workspaceActionsProblem ?? '', /не разобран.*копия: /);
    assert.equal(fs.readdirSync(userData).filter((f) => f.includes('.corrupt-')).length, 1);
    store.load();
    assert.equal(fs.readdirSync(userData).filter((f) => f.includes('.corrupt-')).length, 1, 'повторное чтение копий не плодит');
    assert.throws(() => store.saveLayer('workspace', splitLayer(WORKSPACE, [])), /не разобран.*кнопки записаны не были/);
    assert.equal(fs.readFileSync(own, 'utf8'), '{ not json');
    assert.ok(resolveActions(config, false).problems.some((p) => p.includes('не разобран')));
    fs.writeFileSync(own, JSON.stringify({ version: 2, entries: [] }));
    assert.match(store.load().workspaceActionsProblem ?? '', /версия 2 не поддерживается/);
    assert.throws(() => store.saveLayer('workspace', splitLayer(WORKSPACE, [])), /версия 2/);
  });

  it('воркспейс не открыт: слоя воркспейса нет, запись в него - отказ', () => {
    const { store } = rig({ workspaceFile: () => null });
    const config = store.load();
    assert.equal(config.workspace, undefined);
    assert.equal(config.workspaceActions, undefined);
    assert.throws(() => store.saveLayer('workspace', splitLayer(WORKSPACE, [])), /Воркспейс не открыт/);
  });
});
