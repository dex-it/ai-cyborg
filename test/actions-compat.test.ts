import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { ActionStore, actionsFileOf, GLOBAL_ACTIONS_FILE } from '../src/main/action-store';
import { resolveActions, splitLayer } from '../src/main/action-layers';
import { CommandStore } from '../src/main/command-store';
import { resolveBar } from '../src/main/commands';
import { ProjectStore } from '../src/main/projects';
import type { ActionEntry } from '../src/shared/actions';
import * as legacy from './a23b7ca-commands';

// Копия логики чтения и записи a23b7ca: src/main/command-store.ts (CommandStore) и src/main/projects.ts (ProjectStore.save, loadCommands, saveCommands).
const OLD_OWN_FIELDS = ['commands'] as const;
function oldReadFileObject(file: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(file, 'utf8'));
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}
function oldWriteJsonAtomic(file: string, data: unknown): void {
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
  fs.renameSync(tmp, file);
}
const old = {
  saveProjects(file: string, state: unknown): void {
    const current = oldReadFileObject(file);
    const own = Object.fromEntries(OLD_OWN_FIELDS.flatMap((field) => (current?.[field] === undefined ? [] : [[field, current[field]]])));
    oldWriteJsonAtomic(file, { ...(state as object), ...own });
  },
  loadCommands: (file: string): unknown => oldReadFileObject(file)?.commands,
  saveCommands(file: string, commands: unknown[]): void {
    const base = JSON.parse(fs.readFileSync(file, 'utf8'));
    oldWriteJsonAtomic(file, { ...base, commands });
  },
  readGlobal(file: string): unknown {
    try {
      return JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch {
      return undefined;
    }
  },
  saveGlobal: (file: string, commands: unknown[]): void => oldWriteJsonAtomic(file, commands),
  bar: (userData: string, ws: string) => legacy.resolveBar({ global: old.readGlobal(path.join(userData, 'commands.json')), workspace: old.loadCommands(ws) }, false),
};

const dirs: string[] = [];
after(() => dirs.forEach((d) => fs.rmSync(d, { recursive: true, force: true })));

function rig() {
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'cyborg-actions-compat-'));
  dirs.push(userData);
  const ws = path.join(userData, 'team.cyborg.json');
  const projects = new ProjectStore(ws);
  const commands = new CommandStore(path.join(userData, 'commands.json'));
  return { userData, ws, projects, commands, store: new ActionStore({ userData, workspaceFile: () => ws, commands, projects }) };
}

const GLOBAL: ActionEntry[] = [
  { place: 'bar', label: 'Ревью', text: 'сделай ревью', submit: true, hotkey: 'Alt+R' },
  { place: 'bar', label: 'Линт', kind: 'console', mode: 'background', text: 'npm run lint' },
  { place: 'tree', label: 'Открой в агенте', text: 'посмотри {path}', submit: true },
];
const WORKSPACE: ActionEntry[] = [
  { place: 'bar', label: 'Сборка', text: 'собери проект', submit: true, description: 'сборка' },
  { place: 'bar', label: 'Тесты', kind: 'console', mode: 'terminal', text: 'npm test', hotkey: 'Alt+T' },
  { place: 'bar', label: 'Линт', mode: 'terminal' },
  { place: 'tree', label: 'Тест файла', kind: 'console', mode: 'background', text: 'npx tsx --test {path}', mask: '*.test.ts', gesture: 'alt+left' },
  { place: 'tree', label: 'Копировать путь', disabled: true },
];

function saveNew(r: ReturnType<typeof rig>): void {
  r.store.saveLayer('global', splitLayer(GLOBAL, []));
  r.store.saveLayer('workspace', splitLayer(WORKSPACE, resolveActions(r.store.load(), false).records));
}

const own = (r: ReturnType<typeof rig>) =>
  resolveActions(r.store.load(), false)
    .tree.map((t) => `tree:${t.record.label}:${t.record.kind}:${t.record.disabled}`)
    .concat(resolveActions(r.store.load(), false).bar.map((b) => `bar:${b.label}:${b.kind ?? 'agent'}:${b.mode ?? ''}`));

describe('прежние файлы кнопок на новой версии', () => {
  it('ST-22008 AC-1, цель п.4: прежние commands.json и поле commands без вида - те же кнопки полосы, что у a23b7ca, все текстом агенту', () => {
    const r = rig();
    const globalOld = [{ label: 'Сливай', text: 'сливай', submit: true, hotkey: 'F1' }, { label: 'PR', text: 'сделай PR {branch}', description: 'pr' }];
    const wsOld = [{ label: 'Сливай', disabled: true }, { label: 'Своя', text: '/review', submit: false, hotkey: 'Alt+S' }, { label: 'PR', hotkey: 'F2' }];
    r.commands.saveCommands(globalOld);
    r.projects.saveCommands(wsOld);
    const config = r.store.load();
    const view = resolveActions(config, false);
    const before = old.bar(r.userData, r.ws);
    assert.deepEqual(view.bar, before.rows);
    assert.deepEqual(view.bar, resolveBar(config, false).rows);
    assert.deepEqual(view.issues, before.issues);
    const bars = view.records.filter((rec) => rec.place === 'bar');
    assert.deepEqual(bars.map((rec) => rec.label), ['Своя', 'PR']);
    assert.ok(bars.every((rec) => rec.kind === 'agent' && rec.mode === undefined));
  });
});

describe('откат на прежнюю версию (a23b7ca) с файлами новой', () => {
  it('цель п.5: записи дерева и консольные лежат в своих файлах, которые прежняя версия не читает', () => {
    const r = rig();
    saveNew(r);
    assert.ok(fs.existsSync(actionsFileOf(r.ws)));
    assert.ok(fs.existsSync(path.join(r.userData, GLOBAL_ACTIONS_FILE)));
    const wsText = fs.readFileSync(r.ws, 'utf8') + fs.readFileSync(path.join(r.userData, 'commands.json'), 'utf8');
    for (const label of ['Линт', 'Тесты', 'Тест файла', 'Открой в агенте', 'Копировать путь', 'npm test']) assert.ok(!wsText.includes(label), label);
  });

  it('ST-22008 AC-4: прежняя версия не показывает консольных кнопок и кнопок дерева, замечаний о лишних полях нет; записи не потеряны при откате', () => {
    const r = rig();
    saveNew(r);
    const ownTexts = [actionsFileOf(r.ws), path.join(r.userData, GLOBAL_ACTIONS_FILE)].map((f) => fs.readFileSync(f, 'utf8'));
    const expected = own(r);
    const bar = old.bar(r.userData, r.ws);
    assert.deepEqual(bar.buttons.map((b) => b.label), ['Ревью', 'Сборка']);
    assert.deepEqual(bar.issues, []);
    assert.deepEqual(bar.problems, []);
    old.saveProjects(r.ws, { projects: [{ id: 'p', name: 'P', description: '', repos: ['/r'], trackers: { github: true, gitlab: false } }], lastProjectId: 'p' });
    old.saveCommands(r.ws, [...(old.loadCommands(r.ws) as unknown[]), { label: 'Старая', text: 'из прежней версии' }]);
    old.saveGlobal(path.join(r.userData, 'commands.json'), [...(old.readGlobal(path.join(r.userData, 'commands.json')) as unknown[])]);
    assert.deepEqual([actionsFileOf(r.ws), path.join(r.userData, GLOBAL_ACTIONS_FILE)].map((f) => fs.readFileSync(f, 'utf8')), ownTexts);
    const back = own(r);
    assert.deepEqual(back.filter((x) => !x.includes('Старая')), expected);
    assert.ok(back.includes('bar:Старая:agent:'));
    assert.equal(r.projects.load().projects[0].id, 'p');
  });

  it('ST-22008 AC-4: так же после новой записи прежнего воркспейса userData/projects.json - свой файл projects.actions.json', () => {
    const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'cyborg-actions-compat-'));
    dirs.push(userData);
    const ws = path.join(userData, 'projects.json');
    const store = new ActionStore({ userData, workspaceFile: () => ws, commands: new CommandStore(path.join(userData, 'commands.json')), projects: new ProjectStore(ws) });
    store.saveLayer('workspace', splitLayer(WORKSPACE.slice(0, 2), []));
    assert.ok(fs.existsSync(path.join(userData, 'projects.actions.json')));
    assert.deepEqual(old.bar(userData, ws).buttons.map((b) => b.label), ['Сборка']);
  });
});
