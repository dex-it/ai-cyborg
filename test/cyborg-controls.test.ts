import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, type TestContext } from 'node:test';
import { ActionStore } from '../src/main/action-store';
import { ButtonsService, type ButtonsNotice } from '../src/main/buttons-service';
import { CommandStore } from '../src/main/command-store';
import { MachineConfig } from '../src/main/machine-config';
import { ProjectStore } from '../src/main/projects';
import { gestureLabel } from '../src/shared/actions';
import { cyborgRig } from './cyborg-rig';
import { settle } from './telegram-rig';

const TOOLS = ['list_buttons', 'add_button', 'update_button', 'disable_button'];
const DEPLOY = { label: 'Деплой', text: 'задеплой', project: 'Платежи', reason: 'просьба' };

describe('сессия Cyborg: кнопки и пункты только по слову из окна', () => {
  const refused = async (rig: ReturnType<typeof cyborgRig>): Promise<void> => {
    for (const name of TOOLS) await assert.rejects(rig.call(name, DEPLOY), /только в ходе, который человек начал сам в окне/, name);
    assert.deepEqual(rig.controls, []);
    assert.deepEqual(rig.service.view().cards, []);
    assert.deepEqual(rig.what(), []);
  };

  it('ход по сообщению из Telegram - отказ всем четырём, карточки нет', async (t) => {
    const rig = cyborgRig(t);
    await rig.boot();
    await rig.ask('добавь кнопку');
    await refused(rig);
  });

  it('ход по событию вкладок и вызов вне хода - отказ', async (t) => {
    const rig = cyborgRig(t);
    await rig.boot();
    rig.hook('UserPromptSubmit', { prompt: '[События вкладок] CC1: сдала итог' });
    await refused(rig);
    await rig.answer();
    await refused(rig);
  });

  it('запрос без Enter в окне и перевод строки внутри вставки - отказ', async (t) => {
    const rig = cyborgRig(t);
    await rig.boot();
    rig.hook('UserPromptSubmit', { prompt: 'добавь кнопку' });
    await refused(rig);
    await rig.answer();
    rig.service.write('\x1b[200~добавь\rкнопку\x1b[201~');
    rig.hook('UserPromptSubmit', { prompt: 'добавь кнопку' });
    await refused(rig);
  });

  it('Enter одного хода на следующий не переносится', async (t) => {
    const rig = cyborgRig(t);
    await rig.boot();
    rig.type('привет');
    await rig.answer();
    rig.hook('UserPromptSubmit', { prompt: 'добавь кнопку' });
    await refused(rig);
  });

  it('чужой запрос посреди хода из окна снимает право до конца хода', async (t) => {
    const rig = cyborgRig(t);
    await rig.boot();
    rig.type('добавь кнопку');
    assert.equal(await rig.call('list_buttons', { project: 'Сайт' }), 'набор q');
    rig.hook('UserPromptSubmit', { prompt: '[События вкладок] CC1: сдала итог' });
    await assert.rejects(rig.call('add_button', DEPLOY), /только в ходе/);
    rig.type('да, добавляй');
    await assert.rejects(rig.call('add_button', DEPLOY), /только в ходе/);
    await rig.answer();
    rig.type('добавляй');
    await rig.call('add_button', DEPLOY);
    assert.equal(rig.service.view().cards.length, 1);
  });

  it('Enter в окне, пока сообщение из Telegram не принято, и запрос с его застрявшим текстом права не дают', async (t) => {
    const rig = cyborgRig(t);
    await rig.boot();
    rig.service.sayHuman('из темы', { onState: () => undefined });
    await settle();
    rig.type('чужое из темы');
    await refused(rig);
    rig.process.said.at(-1)?.message.onState({ kind: 'unconfirmed' });
    await rig.answer();
    rig.type('моё из  темы');
    await refused(rig);
  });

  for (const [how, lose] of [
    ['ход закончился', async (rig: ReturnType<typeof cyborgRig>) => rig.answer()],
    ['ход прерван', async (rig: ReturnType<typeof cyborgRig>) => rig.service.processEvent('session:activity', { event: 'Interrupted' })],
    ['отправка не удалась', async (rig: ReturnType<typeof cyborgRig>) => rig.process.said.at(-1)?.message.onState({ kind: 'failed', reason: 'нет' })],
  ] as const)
    it(`${how}, а текст из Telegram остался в строке ввода: Enter в окне права не даёт, следующий свой запрос - даёт`, async (t) => {
      const rig = cyborgRig(t);
      await rig.boot();
      rig.service.sayHuman('добавь кнопку «Деплой»', { onState: () => undefined });
      await settle();
      await lose(rig);
      await settle();
      rig.type('добавь кнопку «Деплой» и ещё');
      await refused(rig);
      await rig.answer();
      rig.type('покажи кнопки');
      assert.equal(await rig.call('list_buttons', { project: 'Сайт' }), 'набор q');
    });

  it('принятое сообщение из Telegram не мешает такому же запросу из окна', async (t) => {
    const rig = cyborgRig(t);
    await rig.boot();
    await rig.ask('покажи кнопки');
    await refused(rig);
    await rig.answer();
    rig.type('покажи кнопки');
    assert.equal(await rig.call('list_buttons', { project: 'Сайт' }), 'набор q');
  });

  it('после просмотра кнопок вкладка со своим заданием - по карточке до нового сообщения человека', async (t) => {
    const rig = cyborgRig(t);
    await rig.boot();
    rig.type('покажи кнопки');
    await rig.call('list_buttons', { project: 'Сайт' });
    const open = { project: 'Платежи', repo: '/repo/api', task: 'сделай', reason: 'просьба' };
    assert.match(await rig.call('open_tab', open), /Ждёт подтверждения/);
    assert.deepEqual(rig.done, []);
    await rig.answer();
    rig.type('открой вкладку');
    await rig.call('open_tab', open);
    assert.equal(rig.done.length, 1);
  });
});

describe('сессия Cyborg: карточка изменения', () => {
  it('до нажатия не исполняется, в Telegram не уходит, показывает проект и текст; «Добавить» исполняет', async (t) => {
    const rig = cyborgRig(t);
    await rig.boot();
    rig.type('добавь пункт');
    const said = await rig.call('add_button', { place: 'tree', label: 'Линт', text: 'eslint {path}', kind: 'console', mode: 'background', mask: '*.ts', hotkey: 'F2', gesture: 'alt+left', project: 'Сайт', reason: 'просьба' });
    assert.match(said, /Ждёт подтверждения/);
    const [card] = rig.service.view().cards;
    assert.equal(card.title, 'Добавить пункт дерева «Линт» в проекте Сайт?');
    assert.deepEqual(card.lines, ['Команда оболочки, в фоне', 'Сочетание: F2', `Жест: ${gestureLabel('alt+left', process.platform === 'darwin')}`, 'Маска имени: *.ts']);
    assert.equal(card.text, 'eslint {path}');
    assert.deepEqual([rig.controls, rig.topic.cards, rig.topic.notes, rig.topic.actions], [[], [], [], []]);
    await rig.answer();
    assert.equal(rig.service.press(card.id, true), undefined);
    await settle();
    assert.equal(rig.controls.length, 1);
    assert.match(rig.controls[0], /^add_button q \{"place":"tree","label":"Линт"/);
    assert.doesNotMatch(rig.controls[0], /reason|project/);
    assert.deepEqual(rig.what(), ['Готово.']);
  });

  it('«Отмена» ничего не меняет; слой всех проектов проекта не требует', async (t) => {
    const rig = cyborgRig(t);
    await rig.boot();
    rig.type('выключи везде');
    await rig.call('disable_button', { label: 'Мердж', layer: 'all', reason: 'просьба' });
    const [card] = rig.service.view().cards;
    assert.equal(card.title, 'Выключить кнопку полосы «Мердж» во всех проектах?');
    rig.service.press(card.id, false);
    await settle();
    assert.deepEqual(rig.controls, []);
    await rig.call('disable_button', { label: 'Мердж', layer: 'all', disabled: false, reason: 'просьба' });
    assert.equal(rig.service.view().cards[0].yes, 'Включить');
  });

  it('неисполнимый вызов отклоняется сразу, без карточки; проект не выбран - ошибка с перечнем', async (t) => {
    const rig = cyborgRig(t);
    await rig.boot();
    rig.type('добавь');
    await assert.rejects(rig.call('add_button', { ...DEPLOY, project: undefined }), /проект не выбран/);
    rig.env.refuses = 'подпись занята';
    await assert.rejects(rig.call('add_button', DEPLOY), /подпись занята/);
    assert.deepEqual(rig.service.view().cards, []);
    assert.deepEqual(rig.what().at(-1), 'Кнопки и пункты не изменены - отказ: подпись занята');
  });
});

describe('служба кнопок: названный проект', () => {
  const stand = (t: TestContext) => {
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cyborg-controls-')));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const ws = path.join(dir, 'team.cyborg.json');
    const project = (id: string, name: string) => {
      fs.mkdirSync(path.join(dir, id));
      return { id, name, description: '', repos: [path.join(dir, id)], trackers: { github: false, gitlab: false } };
    };
    fs.writeFileSync(ws, JSON.stringify({ projects: [project('a', 'Первый'), project('b', 'Второй')], lastProjectId: 'a' }));
    const machine = new MachineConfig(dir);
    const projects = new ProjectStore(ws);
    const commands = new CommandStore(machine);
    const notices: ButtonsNotice[] = [];
    const service = new ButtonsService({
      commands,
      prompts: { read: () => ({ raw: undefined }), savePrompts: () => undefined },
      workspace: () => {
        const now = projects.currentProject();
        return { open: now !== null, id: now?.id, name: now?.name ?? null, load: () => projects.loadCommands(), save: (c) => projects.saveCommands(c) };
      },
      mac: false,
      announce: (notice) => notices.push(notice),
      inProject: (id, fn) => projects.within(id, fn),
      actions: new ActionStore({ machine, workspaceFile: () => ws, commands, projects }),
    });
    const labels = (id: string): string[] => projects.within(id, () => ((projects.loadCommands() as { label: string }[] | undefined) ?? []).map((c) => c.label));
    return { service, projects, notices, labels };
  };

  it('пишет в слой названного, а не выбранного в окне; уведомление называет проект; отмена снимает запись там же', (t) => {
    const { service, projects, notices, labels } = stand(t);
    assert.match(service.tool('add_button', { label: 'Деплой', text: 'д' }, 'b'), /«Деплой» добавлена в проекте «Второй»/);
    assert.deepEqual([labels('a'), labels('b')], [[], ['Деплой']]);
    assert.equal(notices[0].project, 'Второй');
    assert.equal(projects.currentProject()?.id, 'a');
    assert.match(service.list('b'), /Деплой/);
    assert.doesNotMatch(service.list('a'), /Деплой/);
    assert.deepEqual(service.undo(notices[0].undo), {});
    assert.deepEqual(labels('b'), []);
  });

  it('выбранный в окне проект и общий слой уведомление проектом не помечают', (t) => {
    const { service, notices } = stand(t);
    service.tool('add_button', { label: 'Деплой', text: 'д' }, 'a');
    service.tool('add_button', { label: 'Общая', text: 'о', layer: 'all' });
    assert.deepEqual(notices.map((n) => n.project), [undefined, undefined]);
  });

  it('проверка ничего не пишет и называет вид и отправку, какими они станут', (t) => {
    const { service, notices, labels } = stand(t);
    assert.deepEqual(service.check('add_button', { label: 'Сжать', text: '/compact', submit: true }, 'b'), { place: 'bar', label: 'Сжать', layer: 'workspace', text: '/compact', submit: false, kind: 'agent' });
    assert.deepEqual([labels('b'), notices], [[], []]);
    service.tool('add_button', { label: 'Тесты', text: 'npm test', kind: 'console', mode: 'background' }, 'b');
    const changed = service.check('update_button', { label: 'Тесты', text: 'npm run t' }, 'b');
    assert.deepEqual([changed.kind, changed.mode], ['console', 'background']);
    assert.throws(() => service.check('add_button', { label: 'Тесты', text: 'x' }, 'b'), /уже есть/);
  });

  it('проекта уже нет - отказ, выбор в окне цел и после исключения', (t) => {
    const { service, projects } = stand(t);
    assert.throws(() => service.tool('add_button', { label: 'Деплой', text: 'д' }, 'нет'), /Проекта уже нет/);
    assert.throws(() => projects.within('b', () => { throw new Error('сбой'); }), /сбой/);
    assert.equal(projects.currentProject()?.id, 'a');
  });
});
