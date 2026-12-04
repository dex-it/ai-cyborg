import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { ButtonsService } from '../src/main/buttons-service';
import { MAX_COMMANDS_TEXT } from '../src/main/commands';
import { CommandStore } from '../src/main/command-store';
import { MachineConfig } from '../src/main/machine-config';
import { projectFileOf } from '../src/main/project-config';
import { ProjectStore } from '../src/main/projects';

let dir: string;
let file: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cyborg-cmd-'));
  file = path.join(dir, 'team.cyborg.json');
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const project = { id: 'p', name: 'P', description: '', repos: ['/r'], trackers: { github: false, gitlab: false } };
const read = () => JSON.parse(fs.readFileSync(file, 'utf8'));
const button = { label: 'A', text: 'a', submit: true };

describe('ProjectStore: кнопки команд слоя проекта', () => {
  const repo = (): string => {
    const dirPath = path.join(dir, 'repo');
    fs.mkdirSync(dirPath, { recursive: true });
    return fs.realpathSync(dirPath);
  };
  const withProject = (extra: object = {}): ProjectStore => {
    fs.writeFileSync(file, JSON.stringify({ projects: [{ ...project, repos: [repo()] }], lastProjectId: 'p', ...extra }));
    return new ProjectStore(file);
  };
  const projectFile = (): string => projectFileOf(repo());

  it('нет проекта - слой недоступен: undefined, запись отказывает', () => {
    const store = new ProjectStore(file);
    assert.equal(store.loadCommands(), undefined);
    assert.throws(() => store.saveCommands([button]), /Проект не выбран/);
    assert.equal(fs.existsSync(file), false);
  });

  it('файла проекта нет - слой читается из поля commands файла воркспейса', () => {
    const store = withProject();
    assert.equal(store.loadCommands(), undefined);
    fs.writeFileSync(file, JSON.stringify({ projects: [{ ...project, repos: [repo()] }], lastProjectId: 'p', commands: [button] }));
    assert.deepEqual(store.loadCommands(), [button]);
  });

  it('saveCommands создаёт файл проекта в главном репозитории; файл воркспейса остаётся как был', () => {
    const store = withProject({ commands: [{ label: 'Старая', text: 'x' }] });
    const before = fs.readFileSync(file, 'utf8');
    store.saveCommands([button]);
    assert.equal(fs.readFileSync(file, 'utf8'), before);
    assert.deepEqual(JSON.parse(fs.readFileSync(projectFile(), 'utf8')), { version: 1, name: 'P', description: '', trackers: { github: false, gitlab: false }, commands: [button] });
    assert.deepEqual(store.loadCommands(), [button]);
  });

  it('сохранение проектов не теряет кнопки, записанные прежней версией в файл воркспейса', () => {
    const store = withProject({ commands: [button] });
    store.save(store.load());
    assert.deepEqual(read().commands, [button]);
    assert.equal(store.load().projects.length, 1);
  });

  it('негодный файл проекта не затирается записью кнопок', () => {
    const store = withProject();
    fs.mkdirSync(path.dirname(projectFile()), { recursive: true });
    fs.writeFileSync(projectFile(), '{oops');
    assert.throws(() => store.saveCommands([button]), /не разобран.*запись не выполнена/);
    assert.equal(fs.readFileSync(projectFile(), 'utf8'), '{oops');
  });
});

describe('ButtonsService.saveText: запись текста слоя из редактора', () => {
  const rig = () => {
    const saved: unknown[][] = [];
    const service = new ButtonsService({
      commands: { read: () => ({ raw: undefined }), saveCommands: () => undefined },
      prompts: { read: () => ({ raw: undefined }), savePrompts: () => undefined },
      workspace: () => ({ open: true, name: 'W', load: () => undefined, save: (c) => void saved.push(c) }),
      mac: true,
    });
    return { saved, service };
  };

  it('корректный текст проверяется и пишется массивом', () => {
    const { saved, service } = rig();
    assert.deepEqual(service.saveText(JSON.stringify([button]), 'workspace'), {});
    assert.deepEqual(saved, [[button]]);
  });

  it('не строка, слишком длинный, не JSON и негодная кнопка - ошибка в ответе, запись не вызвана', () => {
    const { saved, service } = rig();
    for (const text of [42, null, 'x'.repeat(MAX_COMMANDS_TEXT + 1), '[{', '{}', '[{"label":"A"}]']) {
      assert.ok(service.saveText(text, 'workspace').error, String(text).slice(0, 20));
    }
    assert.deepEqual(saved, []);
  });

  it('отказ записи хранилища - в ответе, без исключения', () => {
    const service = new ButtonsService({
      commands: { read: () => ({ raw: undefined }), saveCommands: () => undefined },
      prompts: { read: () => ({ raw: undefined }), savePrompts: () => undefined },
      workspace: () => ({
        open: true,
        name: 'W',
        load: () => undefined,
        save: () => {
          throw new Error('диск полон');
        },
      }),
      mac: true,
    });
    assert.deepEqual(service.saveText('[]', 'workspace'), { error: 'диск полон' });
  });
});

describe('CommandStore: общий набор кнопок в настройках машины', () => {
  it('нет файлов - undefined без замечания; записанный массив читается как есть', () => {
    const store = new CommandStore(new MachineConfig(dir));
    assert.deepEqual(store.read(), { raw: undefined });
    store.saveCommands([button]);
    assert.deepEqual(store.read(), { raw: [button] });
  });

  it('прежний commands.json читается, пока нет config.json', () => {
    fs.writeFileSync(path.join(dir, 'commands.json'), JSON.stringify([button]));
    assert.deepEqual(new CommandStore(new MachineConfig(dir)).read(), { raw: [button] });
  });

  it('повреждённый прежний файл - замечание при чтении, запись его не затирает', () => {
    const shared = path.join(dir, 'commands.json');
    fs.writeFileSync(shared, '[oops');
    const store = new CommandStore(new MachineConfig(dir));
    assert.match(store.read().problem ?? '', /не разобран/);
    assert.throws(() => store.saveCommands([button]), /кнопки записаны не были/);
    assert.equal(fs.readFileSync(shared, 'utf8'), '[oops');
    assert.equal(fs.existsSync(path.join(dir, 'config.json')), false);
  });
});
