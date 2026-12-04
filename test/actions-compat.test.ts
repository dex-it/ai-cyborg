import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';
import { actionsFileOf } from '../src/main/action-store';
import { resolveActions, splitLayer } from '../src/main/action-layers';
import { projectFileOf } from '../src/main/project-config';
import { resolveBar } from '../src/main/commands';
import { layerRig } from './layer-rig';
import type { ActionEntry } from '../src/shared/actions';
import * as legacy from './a23b7ca-commands';

// Копия логики чтения и записи a23b7ca: commands.json, поле commands файла воркспейса и перенос проектов.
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
  return { userData, ...layerRig(userData) };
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
    old.saveGlobal(path.join(r.userData, 'commands.json'), globalOld);
    old.saveCommands(r.ws, wsOld);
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
  const seed = (r: ReturnType<typeof rig>): void => {
    old.saveGlobal(path.join(r.userData, 'commands.json'), [{ label: 'Ревью', text: 'сделай ревью', submit: true }]);
    old.saveCommands(r.ws, [{ label: 'Сборка', text: 'собери проект', submit: true }]);
  };
  const legacyFiles = (r: ReturnType<typeof rig>): (string | null)[] =>
    [path.join(r.userData, 'commands.json'), path.join(r.userData, 'prompts.json'), path.join(r.userData, 'actions.json'), r.ws, actionsFileOf(r.ws)].map((f) => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : null));

  it('ST-22008 AC-4: запись слоёв не трогает прежние файлы и не создаёт прежних файлов действий: откат видит кнопки, как они были', () => {
    const r = rig();
    seed(r);
    const before = legacyFiles(r);
    const bar = old.bar(r.userData, r.ws);
    saveNew(r);
    assert.deepEqual(legacyFiles(r), before);
    assert.deepEqual(old.bar(r.userData, r.ws), bar);
    assert.ok(fs.existsSync(r.machine.file));
    assert.ok(fs.existsSync(projectFileOf(r.repo)));
  });

  it('новые записи дерева и консольные лежат в config.json и project.json, а в массивах кнопок их нет', () => {
    const r = rig();
    saveNew(r);
    const config = JSON.parse(fs.readFileSync(r.machine.file, 'utf8'));
    const project = JSON.parse(fs.readFileSync(projectFileOf(r.repo), 'utf8'));
    assert.deepEqual(config.actions.entries.map((e: ActionEntry) => e.label), ['Линт', 'Открой в агенте']);
    assert.ok(project.actions.entries.some((e: ActionEntry) => e.label === 'Тест файла'));
    const barText = JSON.stringify([config.commands, project.commands]);
    for (const label of ['Тесты', 'Тест файла', 'Открой в агенте', 'Копировать путь', 'npm test']) assert.ok(!barText.includes(label), label);
  });

  it('первая запись переносит прежние кнопки в новые файлы: после неё они читаются оттуда', () => {
    const r = rig();
    seed(r);
    r.store.saveLayer('global', splitLayer(GLOBAL, []));
    r.store.saveLayer('workspace', splitLayer(WORKSPACE, resolveActions(r.store.load(), false).records));
    assert.deepEqual(own(r).filter((x) => x.startsWith('bar:')).map((x) => x.split(':')[1]).sort(), ['Линт', 'Ревью', 'Сборка', 'Тесты']);
    assert.equal(r.projects.load().projects[0].id, 'p');
  });

  it('прежний воркспейс userData/projects.json: слой проекта пишется в файл проекта, projects.actions.json не создаётся', () => {
    const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'cyborg-actions-compat-'));
    dirs.push(userData);
    const r = layerRig(userData);
    r.store.saveLayer('workspace', splitLayer(WORKSPACE.slice(0, 2), []));
    assert.ok(fs.existsSync(projectFileOf(r.repo)));
    assert.equal(fs.existsSync(path.join(userData, 'projects.actions.json')), false);
    assert.deepEqual(old.bar(userData, r.ws).buttons.map((b) => b.label), []);
  });
});
