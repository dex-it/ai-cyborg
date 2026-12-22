import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { projectFileOf, mainRepoOf } from '../src/main/project-config';
import { ProjectStore, type Project, type ProjectsState } from '../src/main/projects';

let dir: string;
let ws: string;
let repoA: string;
let repoB: string;
beforeEach(() => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cyborg-pcfg-')));
  ws = path.join(dir, 'team.cyws');
  repoA = path.join(dir, 'a');
  repoB = path.join(dir, 'b');
  fs.mkdirSync(repoA);
  fs.mkdirSync(repoB);
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const off = { github: false, gitlab: false };
const proj = (id: string, repo: string, over: Partial<Project> = {}): Project => ({ id, name: id.toUpperCase(), description: '', repos: [repo], trackers: off, ...over });
const stateOf = (...projects: Project[]): ProjectsState => ({ projects, lastProjectId: projects[0]?.id ?? null });
const projectJson = (repo: string): Record<string, unknown> => JSON.parse(fs.readFileSync(projectFileOf(repo), 'utf8'));
const seed = (state: ProjectsState): ProjectStore => {
  fs.writeFileSync(ws, JSON.stringify(state));
  return new ProjectStore(ws);
};
const quiet = <T>(fn: () => T): T => {
  const warn = console.warn;
  console.warn = () => undefined;
  try {
    return fn();
  } finally {
    console.warn = warn;
  }
};

describe('файл проекта .cyborg/project.json: общие поля', () => {
  it('главный репозиторий: отметка, если входит в repos, иначе первый', () => {
    const marks = path.join(dir, 'passport-local.json');
    fs.writeFileSync(marks, JSON.stringify({ mains: { p: repoB, q: '/чужой' } }));
    assert.equal(mainRepoOf({ id: 'p', repos: [repoA, repoB] }, marks), repoB);
    assert.equal(mainRepoOf({ id: 'q', repos: [repoA, repoB] }, marks), repoA);
    assert.equal(mainRepoOf({ id: 'p', repos: [repoA, repoB] }), repoA);
    assert.equal(mainRepoOf({ id: 'p', repos: [] }, marks), null);
  });

  it('поля файла проекта перекрывают запись воркспейса, прочие поля записи остаются', () => {
    const store = seed(stateOf(proj('p', repoA, { name: 'Старое', hosts: ['h'] })));
    fs.mkdirSync(path.join(repoA, '.cyborg'));
    fs.writeFileSync(projectFileOf(repoA), JSON.stringify({ version: 1, name: 'Новое', description: 'о', trackers: { github: true, gitlab: false }, jira: { enabled: true, projects: ['ab'] } }));
    const [p] = store.load().projects;
    assert.equal(p.name, 'Новое');
    assert.equal(p.description, 'о');
    assert.deepEqual(p.trackers, { github: true, gitlab: false });
    assert.deepEqual(p.jira, { enabled: true, projects: ['AB'] });
    assert.deepEqual(p.hosts, ['h']);
    assert.deepEqual(p.repos, [repoA]);
  });

  it('негодный файл проекта: проект из записи воркспейса, замечание видно, загрузка не падает', () => {
    const store = seed(stateOf(proj('p', repoA, { name: 'Запись' })));
    fs.mkdirSync(path.join(repoA, '.cyborg'));
    fs.writeFileSync(projectFileOf(repoA), '{oops');
    assert.equal(quiet(() => store.load()).projects[0].name, 'Запись');
    assert.match(store.projectFileProblems()[0].problem, /не разобран/);
    assert.equal(fs.readFileSync(projectFileOf(repoA), 'utf8'), '{oops');
  });

  it('выбор проекта (смена lastProjectId) не создаёт и не меняет файл проекта ни в одном репозитории', () => {
    const store = seed(stateOf(proj('p', repoA), proj('q', repoB)));
    const state = store.load();
    store.save({ ...state, lastProjectId: 'q' });
    store.save({ ...state, lastProjectId: 'p' });
    assert.equal(fs.existsSync(path.join(repoA, '.cyborg')), false);
    assert.equal(fs.existsSync(path.join(repoB, '.cyborg')), false);
    assert.equal(JSON.parse(fs.readFileSync(ws, 'utf8')).lastProjectId, 'p');
  });

  it('смена имени пишет файл проекта, сохраняя его разделы commands и actions; запись воркспейса остаётся запасной копией', () => {
    const store = seed(stateOf(proj('p', repoA)));
    store.saveLayer({ commands: [{ label: 'A', text: 'a' }], actions: { version: 1, entries: [] } });
    const state = store.load();
    store.save({ ...state, projects: [{ ...state.projects[0], name: 'Другое' }] });
    const file = projectJson(repoA);
    assert.equal(file.name, 'Другое');
    assert.deepEqual(file.commands, [{ label: 'A', text: 'a' }]);
    assert.deepEqual(file.actions, { version: 1, entries: [] });
    assert.equal(JSON.parse(fs.readFileSync(ws, 'utf8')).projects[0].name, 'Другое');
    assert.equal(new ProjectStore(ws).load().projects[0].name, 'Другое');
  });

  it('смена источников и Jira тоже пишется; повторное сохранение без изменений файл не переписывает', () => {
    const store = seed(stateOf(proj('p', repoA)));
    const state = store.load();
    store.save({ ...state, projects: [{ ...state.projects[0], trackers: { github: true, gitlab: false }, jira: { enabled: true, projects: ['AB'] } }] });
    const file = projectJson(repoA);
    assert.deepEqual(file.trackers, { github: true, gitlab: false });
    assert.deepEqual(file.jira, { enabled: true, projects: ['AB'] });
    fs.utimesSync(projectFileOf(repoA), new Date(1000), new Date(1000));
    store.save(store.load());
    assert.equal(fs.statSync(projectFileOf(repoA)).mtimeMs, 1000);
  });

  it('новый проект (записи раньше не было) получает файл проекта', () => {
    const store = new ProjectStore(ws);
    store.save(stateOf(proj('p', repoA, { name: 'Новый' })));
    assert.equal(projectJson(repoA).name, 'Новый');
    assert.equal(projectJson(repoA).version, 1);
  });

  it('проект с несколькими репозиториями: файл в репозитории с отметкой', () => {
    const marks = path.join(dir, 'passport-local.json');
    fs.writeFileSync(marks, JSON.stringify({ mains: { p: repoB } }));
    const store = new ProjectStore(ws, undefined, undefined, marks);
    store.save(stateOf({ ...proj('p', repoA), repos: [repoA, repoB] }));
    assert.equal(fs.existsSync(projectFileOf(repoA)), false);
    assert.equal(projectJson(repoB).name, 'P');
  });
});

describe('один главный репозиторий у двух проектов', () => {
  it('общие поля остаются в записях воркспейса: файл проекта их не перекрывает и не пишется', () => {
    const store = seed(stateOf(proj('p', repoA, { name: 'Первый' }), proj('q', repoA, { name: 'Второй' })));
    fs.mkdirSync(path.join(repoA, '.cyborg'));
    fs.writeFileSync(projectFileOf(repoA), JSON.stringify({ version: 1, name: 'Файл' }));
    assert.deepEqual(store.load().projects.map((p) => p.name), ['Первый', 'Второй']);
    const state = store.load();
    store.save({ ...state, projects: [{ ...state.projects[0], name: 'Иное' }, state.projects[1]] });
    assert.equal(projectJson(repoA).name, 'Файл');
    assert.equal(JSON.parse(fs.readFileSync(ws, 'utf8')).projects[0].name, 'Иное');
  });
});

describe('слой кнопок проекта', () => {
  it('текущий проект - lastProjectId, иначе первый; проектов нет - слоя нет', () => {
    const store = seed({ projects: [proj('p', repoA), proj('q', repoB)], lastProjectId: 'q' });
    assert.equal(store.currentProject()?.id, 'q');
    fs.writeFileSync(ws, JSON.stringify({ projects: [proj('p', repoA), proj('q', repoB)], lastProjectId: 'нет' }));
    assert.equal(store.currentProject()?.id, 'p');
    assert.equal(new ProjectStore(path.join(dir, 'none.cyws')).layer(), null);
  });

  it('без файла проекта слой читается из прежних поля commands и .actions.json; запись слоя создаёт файл проекта', () => {
    seed({ ...stateOf(proj('p', repoA)), commands: [{ label: 'Старая', text: 'x' }] } as ProjectsState);
    const store = new ProjectStore(ws);
    assert.deepEqual(store.layer()?.commands, [{ label: 'Старая', text: 'x' }]);
    assert.equal(store.layer()?.actions, undefined);
    store.saveLayer({ commands: [{ label: 'Новая', text: 'y' }] });
    assert.deepEqual(projectJson(repoA).commands, [{ label: 'Новая', text: 'y' }]);
    assert.equal(projectJson(repoA).name, 'P');
    assert.deepEqual(store.layer()?.commands, [{ label: 'Новая', text: 'y' }]);
  });

  it('слой другого проекта после смены выбора - из его репозитория', () => {
    const store = seed({ projects: [proj('p', repoA), proj('q', repoB)], lastProjectId: 'p' });
    store.saveLayer({ commands: [{ label: 'P', text: 'p' }] });
    fs.writeFileSync(ws, JSON.stringify({ projects: [proj('p', repoA), proj('q', repoB)], lastProjectId: 'q' }));
    assert.equal(store.layer()?.commands, undefined);
    store.saveLayer({ commands: [{ label: 'Q', text: 'q' }] });
    assert.deepEqual(projectJson(repoA).commands, [{ label: 'P', text: 'p' }]);
    assert.deepEqual(projectJson(repoB).commands, [{ label: 'Q', text: 'q' }]);
  });
});

describe('символьная ссылка на месте .cyborg или project.json', () => {
  it('ссылка на .cyborg: не читается и не пишется, внешний каталог цел', () => {
    const outside = path.join(dir, 'outside');
    fs.mkdirSync(outside);
    fs.writeFileSync(path.join(outside, 'project.json'), JSON.stringify({ version: 1, name: 'Чужое' }));
    fs.symlinkSync(outside, path.join(repoA, '.cyborg'));
    const store = seed(stateOf(proj('p', repoA, { name: 'Запись' })));
    quiet(() => {
      assert.equal(store.load().projects[0].name, 'Запись');
      assert.match(store.layer()?.problem ?? '', /символьная ссылка/);
      assert.throws(() => store.saveLayer({ commands: [] }), /символьная ссылка/);
      const state = store.load();
      store.save({ ...state, projects: [{ ...state.projects[0], name: 'Иное' }] });
    });
    assert.deepEqual(fs.readdirSync(outside), ['project.json']);
    assert.equal(JSON.parse(fs.readFileSync(path.join(outside, 'project.json'), 'utf8')).name, 'Чужое');
    assert.equal(JSON.parse(fs.readFileSync(ws, 'utf8')).projects[0].name, 'Иное');
  });

  it('ссылка на project.json: не читается и не пишется', () => {
    const target = path.join(dir, 'target.json');
    fs.writeFileSync(target, JSON.stringify({ version: 1, name: 'Чужое', commands: [] }));
    fs.mkdirSync(path.join(repoA, '.cyborg'));
    fs.symlinkSync(target, projectFileOf(repoA));
    const store = seed(stateOf(proj('p', repoA, { name: 'Запись' })));
    quiet(() => {
      assert.equal(store.load().projects[0].name, 'Запись');
      assert.throws(() => store.saveLayer({ commands: [{ label: 'x', text: 'x' }] }), /символьная ссылка/);
    });
    assert.equal(JSON.parse(fs.readFileSync(target, 'utf8')).name, 'Чужое');
    assert.ok(fs.lstatSync(projectFileOf(repoA)).isSymbolicLink());
  });
});
