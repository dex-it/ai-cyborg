import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { ActionStore, actionsFileOf, GLOBAL_ACTIONS_FILE } from '../src/main/action-store';
import { resolveActions, splitLayer } from '../src/main/action-layers';
import { projectFileOf } from '../src/main/project-config';
import type { ActionEntry } from '../src/shared/actions';
import { layerRig } from './layer-rig';

const dirs: string[] = [];
after(() => dirs.forEach((d) => fs.rmSync(d, { recursive: true, force: true })));

function rig() {
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'cyborg-action-store-'));
  dirs.push(userData);
  const r = layerRig(userData);
  return { userData, ...r, own: actionsFileOf(r.ws), projectJson: projectFileOf(r.repo) };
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

describe('хранилище слоёв действий: разделы файлов', () => {
  it('прежний файл слоя - рядом с файлом воркспейса с концом «.actions.json», у прежнего projects.json - projects.actions.json', () => {
    assert.equal(actionsFileOf('/w/foo.cyborg.json'), '/w/foo.cyborg.actions.json');
    assert.equal(actionsFileOf('/w/foo.cyws'), '/w/foo.cyws.actions.json');
    assert.equal(actionsFileOf('/u/projects.json'), '/u/projects.actions.json');
    assert.equal(GLOBAL_ACTIONS_FILE, 'actions.json');
  });

  it('load отдаёт кнопки и действия каждого слоя; без действий поля пустые и без замечаний', () => {
    const { store, commands, projects } = rig();
    commands.saveCommands([{ label: 'Общая', text: 'общая' }]);
    projects.saveCommands([{ label: 'Своя', text: 'своя' }]);
    assert.deepEqual(store.load(), { global: [{ label: 'Общая', text: 'общая' }], workspace: [{ label: 'Своя', text: 'своя' }], globalActions: undefined, workspaceActions: undefined });
  });

  it('раздел действий без записей не создаётся; существующий и ставший пустым пишется { version: 1, entries: [] }', () => {
    const { store, projectJson } = rig();
    store.saveLayer('workspace', splitLayer(WORKSPACE.slice(0, 1), []));
    assert.equal('actions' in JSON.parse(fs.readFileSync(projectJson, 'utf8')), false);
    store.saveLayer('workspace', splitLayer(WORKSPACE, []));
    assert.ok(JSON.parse(fs.readFileSync(projectJson, 'utf8')).actions.entries.length);
    store.saveLayer('workspace', splitLayer(WORKSPACE.slice(0, 1), []));
    assert.deepEqual(JSON.parse(fs.readFileSync(projectJson, 'utf8')).actions, { version: 1, entries: [] });
  });

  it('общий слой: записи дерева и консольные - в разделе actions config.json, записи полосы вида agent - в разделе commands', () => {
    const { store, machine, commands } = rig();
    store.saveLayer('global', splitLayer(WORKSPACE, []));
    assert.deepEqual(commands.read().raw, [{ label: 'Сборка', text: 'собери проект', submit: true }]);
    const file = JSON.parse(fs.readFileSync(machine.file, 'utf8'));
    assert.equal(file.version, 1);
    assert.deepEqual(file.actions.entries.map((e: ActionEntry) => e.label), ['Тесты', 'Тест файла', 'Объясни']);
    assert.deepEqual(records(store), NEW_RECORDS);
  });

  it('слой проекта: оба раздела в .cyborg/project.json главного репозитория, прежние файлы не создаются', () => {
    const { store, projectJson, own, ws } = rig();
    const wsBefore = fs.readFileSync(ws, 'utf8');
    store.saveLayer('workspace', splitLayer(WORKSPACE, []));
    const file = JSON.parse(fs.readFileSync(projectJson, 'utf8'));
    assert.deepEqual(file.commands, [{ label: 'Сборка', text: 'собери проект', submit: true }]);
    assert.equal(file.actions.entries.length, 3);
    assert.equal(fs.existsSync(own), false);
    assert.equal(fs.readFileSync(ws, 'utf8'), wsBefore);
    assert.deepEqual(records(store), NEW_RECORDS);
  });

  it('прежний слой воркспейса - поле commands и <воркспейс>.actions.json - читается, пока в файле проекта нет разделов', () => {
    const { store, ws, own, projects } = rig();
    const state = JSON.parse(fs.readFileSync(ws, 'utf8'));
    fs.writeFileSync(ws, JSON.stringify({ ...state, commands: [{ label: 'Сборка', text: 'собери проект', submit: true }] }));
    fs.writeFileSync(own, JSON.stringify({ version: 1, entries: WORKSPACE.slice(1) }));
    assert.deepEqual(records(store), NEW_RECORDS);
    assert.equal(projects.layer()?.file !== null, true);
  });

  it('ST-22008 AC-3: сохранение проектов не теряет записи дерева и консольные записи слоя', () => {
    const { store, projects } = rig();
    store.saveLayer('workspace', splitLayer(WORKSPACE, []));
    assert.deepEqual(records(store), NEW_RECORDS);
    projects.save(projects.load());
    projects.save({ ...projects.load(), lastProjectId: null });
    assert.deepEqual(records(store), NEW_RECORDS);
    assert.equal(projects.load().projects.length, 1);
  });

  it('ST-22008 AC-5: в массивах кнопок обоих слоёв нет полей kind, mode, place, applies, mask, gesture, after и нет записей дерева и консольных', () => {
    const { store, machine, projectJson } = rig();
    store.saveLayer('global', splitLayer(WORKSPACE, []));
    store.saveLayer('workspace', splitLayer([...WORKSPACE, { place: 'bar', label: 'Тесты', mode: 'terminal' } as ActionEntry].slice(1), resolveActions(store.load(), false).records));
    const known = ['label', 'text', 'submit', 'hotkey', 'description', 'disabled'];
    const arrays = [JSON.parse(fs.readFileSync(machine.file, 'utf8')).commands, JSON.parse(fs.readFileSync(projectJson, 'utf8')).commands] as Record<string, unknown>[][];
    for (const array of arrays) {
      assert.ok(Array.isArray(array));
      for (const entry of array) assert.deepEqual(Object.keys(entry).filter((k) => !known.includes(k)), [], JSON.stringify(entry));
      assert.deepEqual(array.map((e) => e.label).filter((l) => l !== 'Сборка'), []);
    }
  });
});

describe('запись слоя одним файлом и сверка с диском', () => {
  it('сбой записи файла проекта оставляет слой прежним: прежний файл действий и файл воркспейса целы', () => {
    const r = rig();
    fs.writeFileSync(r.own, JSON.stringify({ version: 1, entries: WORKSPACE.slice(1) }));
    fs.mkdirSync(path.dirname(r.projectJson), { recursive: true });
    fs.mkdirSync(r.projectJson);
    assert.throws(() => r.store.saveLayer('workspace', splitLayer(WORKSPACE.slice(1, 2), [])), /project\.json|EISDIR/);
    assert.deepEqual(JSON.parse(fs.readFileSync(r.own, 'utf8')).entries.length, 3);
  });

  it('снимок слоя: изменился на диске любой из двух разделов - «Кнопки изменились на диске после открытия окна», ничего не записано', () => {
    const { store, projectJson, projects } = rig();
    store.saveLayer('workspace', splitLayer(WORKSPACE, []));
    const snap = store.snapshot('workspace');
    const file = JSON.parse(fs.readFileSync(projectJson, 'utf8'));
    fs.writeFileSync(projectJson, JSON.stringify({ ...file, actions: { version: 1, entries: [] } }));
    assert.throws(() => store.saveLayer('workspace', splitLayer(WORKSPACE.slice(0, 1), []), snap), { message: 'Кнопки изменились на диске после открытия окна' });
    fs.writeFileSync(projectJson, JSON.stringify(file));
    const snap2 = store.snapshot('workspace');
    projects.saveCommands([{ label: 'Другая', text: 'другая' }]);
    assert.throws(() => store.saveLayer('workspace', splitLayer(WORKSPACE.slice(0, 1), []), snap2), { message: 'Кнопки изменились на диске после открытия окна' });
    store.saveLayer('workspace', splitLayer(WORKSPACE.slice(0, 1), []), store.snapshot('workspace'));
  });

  it('снимок общего слоя - канонический JSON разделов config.json, не текст файла', () => {
    const { store, machine } = rig();
    store.saveLayer('global', splitLayer(WORKSPACE, []));
    const snap = store.snapshot('global');
    fs.writeFileSync(machine.file, JSON.stringify(JSON.parse(fs.readFileSync(machine.file, 'utf8')), null, 4));
    store.saveLayer('global', splitLayer(WORKSPACE, []), snap);
    machine.write({ prompts: { 'mr.ci': { text: 'свой' } } });
    store.saveLayer('global', splitLayer(WORKSPACE, []), snap);
  });

  it('снимок не меняется от сохранения проектов: сверяется раздел слоя, а не текст файла воркспейса', () => {
    const { store, projects } = rig();
    store.saveLayer('workspace', splitLayer(WORKSPACE, []));
    const snap = store.snapshot('workspace');
    projects.save({ ...projects.load(), lastProjectId: 'x' });
    store.saveLayer('workspace', splitLayer(WORKSPACE, []), snap);
  });

  it('испорченный прежний файл действий: замечание с копией, «Сохранить» отказывает и файл не трогает; версия не 1 - замечание без копии', () => {
    const { store, own, userData, projectJson } = rig();
    fs.writeFileSync(own, '{ not json');
    const config = store.load();
    assert.match(config.workspaceActionsProblem ?? '', /не разобран.*копия: /);
    assert.equal(fs.readdirSync(userData).filter((f) => f.includes('.corrupt-')).length, 1);
    store.load();
    assert.equal(fs.readdirSync(userData).filter((f) => f.includes('.corrupt-')).length, 1, 'повторное чтение копий не плодит');
    assert.throws(() => store.saveLayer('workspace', splitLayer(WORKSPACE, [])), /не разобран.*кнопки записаны не были/);
    assert.equal(fs.readFileSync(own, 'utf8'), '{ not json');
    assert.equal(fs.existsSync(projectJson), false);
    assert.ok(resolveActions(config, false).problems.some((p) => p.includes('не разобран')));
    fs.writeFileSync(own, JSON.stringify({ version: 2, entries: [] }));
    assert.match(store.load().workspaceActionsProblem ?? '', /версия 2 не поддерживается/);
    assert.throws(() => store.saveLayer('workspace', splitLayer(WORKSPACE, [])), /версия 2/);
  });

  it('негодный config.json: замечание у всех разделов общего слоя, запись отказывает, файл и копия на месте', () => {
    const { store, machine, userData } = rig();
    fs.writeFileSync(machine.file, '{ oops');
    const config = store.load();
    assert.match(config.globalProblem ?? '', /config\.json.*не разобран.*копия: /);
    assert.match(config.globalActionsProblem ?? '', /не разобран/);
    assert.throws(() => store.saveLayer('global', splitLayer(WORKSPACE, [])), /кнопки записаны не были/);
    assert.equal(fs.readFileSync(machine.file, 'utf8'), '{ oops');
    assert.equal(fs.readdirSync(userData).filter((f) => f.includes('config.json.corrupt-')).length, 1);
  });

  it('проектов нет: слоя проекта нет, запись в него - отказ', () => {
    const base = rig();
    const store = new ActionStore({ machine: base.machine, workspaceFile: () => base.ws, commands: base.commands, projects: { layer: () => null, saveLayer: () => undefined } });
    const config = store.load();
    assert.equal(config.workspace, undefined);
    assert.equal(config.workspaceActions, undefined);
    assert.throws(() => store.saveLayer('workspace', splitLayer(WORKSPACE, [])), /Проект не выбран/);
  });
});
