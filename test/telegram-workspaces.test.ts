import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it, type TestContext } from 'node:test';
import type { TelegramService } from '../src/main/telegram/service';
import { HANDOVER_MS } from '../src/main/telegram/handover';
import { stateText } from '../src/shared/telegram';
import { bound, FakeSessions, settle, until, type Rig } from './telegram-rig';

const OTHER = '/w/other.cyws';
const DONE = 'Ход завершён, ждёт ответа';

interface Pair {
  rig: Rig;
  other: TelegramService;
  /** Вкладки второго воркспейса. */
  theirs: FakeSessions;
}

/** main держит бота, в other он тоже включён; у обоих есть вкладка CC1. */
async function pair(t: TestContext): Promise<Pair> {
  const rig = await bound(t);
  rig.sessions.add(1, { dirs: ['/repo/main-tab'], lastAnswer: 'готово в main' });
  rig.event('session:waiting', { id: 1, reason: DONE });
  const theirs = new FakeSessions();
  theirs.add(1, { dirs: ['/repo/other-tab'], lastAnswer: 'готово в other' });
  theirs.add(2, { dirs: ['/repo/other-busy'], state: 'working' });
  const other = rig.second(9, OTHER, theirs);
  other.setEnabled(true);
  await settle();
  assert.equal(other.view().state.kind, 'busy-window');
  return { rig, other, theirs };
}

const ask = async (rig: Rig, text: string, thread?: number): Promise<void> => {
  rig.tg.push(rig.tg.message(text, { thread }));
  await settle();
};
const press = async (rig: Rig, label: string): Promise<void> => {
  rig.tg.press(label);
  await settle();
};
const go = async ({ rig, other }: Pair): Promise<void> => {
  await ask(rig, '/workspaces');
  await press(rig, 'Перейти: other');
  other.refresh();
  await settle();
};
const handover = (rig: Rig): string => path.join(rig.userData, 'telegram-handover.json');
const expire = (rig: Rig): void => {
  const { to } = JSON.parse(fs.readFileSync(handover(rig), 'utf8'));
  fs.writeFileSync(handover(rig), JSON.stringify({ to, at: Date.now() - HANDOVER_MS }));
};

describe('воркспейсы в общей теме (FR-23012)', () => {
  it('/workspaces: кто отвечает, открытые и закрытые с кнопкой; окно без бота без названия', async (t) => {
    const { rig } = await pair(t);
    const closed = rig.second(11, '/w/closed.cyws');
    closed.setEnabled(true);
    closed.close();
    rig.workspaces.recent = () => ['/w/silent.cyws', '/w/old.cyws', OTHER];
    rig.workspaces.opened.add('/w/silent.cyws');
    await ask(rig, '/workspaces');
    const text = rig.tg.texts().join('\n');
    assert.match(text, /● main - отвечает сейчас, вкладок: 1\n○ other - открыт\n○ closed - закрыт, откроется на компьютере/);
    assert.match(text, /Открыты ещё и без бота: 1/);
    assert.doesNotMatch(rig.tg.all(), /silent|old/);
    assert.deepEqual(rig.tg.labels().slice(-3), ['Перейти: other', 'Открыть: closed', 'Вкладки']);
  });

  it('один воркспейс: подсказка, где включить бота в другом', async (t) => {
    const rig = await bound(t);
    await ask(rig, '/workspaces');
    assert.match(rig.tg.all(), /● main - отвечает сейчас, вкладок: 0[\s\S]*когда бот включён в окне нужного воркспейса/);
  });

  it('кнопки ведут от вкладок к воркспейсам и обратно', async (t) => {
    const { rig } = await pair(t);
    await ask(rig, '/sessions');
    await press(rig, 'Воркспейсы');
    assert.match(rig.tg.texts().at(-1) ?? '', /отвечает сейчас/);
    await press(rig, 'Вкладки');
    assert.match(rig.tg.texts().at(-1) ?? '', /Вкладки воркспейса/);
  });

  it('команда бота в теме вкладки исполняется там же, в сессию не уходит; прочие с «/» отвергаются', async (t) => {
    const { rig } = await pair(t);
    const thread = rig.tg.threadOf('main-tab');
    await ask(rig, '/workspaces', thread);
    assert.match(rig.tg.texts(thread).at(-1) ?? '', /отвечает сейчас/);
    await ask(rig, '/clear', thread);
    assert.match(rig.tg.texts(thread).at(-1) ?? '', /это команда Claude Code/);
    assert.deepEqual(rig.sessions.said, []);
  });

  it('тёзок различает каталог, файла больше нет - в списке его нет', async (t) => {
    const { rig } = await pair(t);
    for (const [pid, file] of [[12, '/a/twin.cyws'], [13, '/b/twin.cyws'], [14, '/w/gone.cyws']] as const) rig.second(pid, file).setEnabled(true);
    rig.workspaces.exists = (...[file]: [string?]) => file !== '/w/gone.cyws';
    await ask(rig, '/workspaces');
    assert.match(rig.tg.all(), /twin \(a\)[\s\S]*twin \(b\)/);
    assert.doesNotMatch(rig.tg.all(), /gone/);
  });
});

describe('переход в другой воркспейс (FR-23012)', () => {
  it('бот у выбранного окна, темы его вкладок заведены с состоянием, прежние отмечены', async (t) => {
    const two = await pair(t);
    const { rig, other } = two;
    const old = rig.tg.threadOf('main-tab');
    await go(two);
    assert.equal(stateText(other.view().state), 'работает');
    assert.equal(stateText(rig.service.view().state), 'занят другим окном Cyborg: other');
    assert.equal(rig.tg.topics.get(old), '⏸ CC1 · ai-cyborg · main-tab');
    const said = rig.tg.texts().join('\n');
    assert.match(said, /Теперь отвечает воркспейс «other»/);
    assert.match(said, /Вкладки воркспейса[\s\S]*other-tab - ждёт ответа[\s\S]*other-busy - работает/);
    assert.match(rig.tg.texts(rig.tg.threadOf('other-tab')).join('\n'), /Вкладка ждёт ответа[\s\S]*готово в other/);
    assert.match(rig.tg.texts(rig.tg.threadOf('other-busy')).join('\n'), /Вкладка работает/);
  });

  it('текст уходит вкладке нового воркспейса; в прежней теме сказано, куда перейти', async (t) => {
    const two = await pair(t);
    const { rig, theirs } = two;
    const old = rig.tg.threadOf('main-tab');
    await go(two);
    await ask(rig, 'делай', rig.tg.threadOf('other-tab'));
    assert.deepEqual(theirs.said.map(({ id, text }) => [id, text]), [[1, 'делай']]);
    await ask(rig, 'а ты?', old);
    assert.match(rig.tg.texts(old).join('\n'), /Не доставлено: сессия в другом окне Cyborg, воркспейс «main»: перейти к нему - \/workspaces/);
    assert.deepEqual(rig.sessions.said, []);
  });

  it('возврат: темы те же и без отметки, увиденное не повторяется, новое показано', async (t) => {
    const two = await pair(t);
    const { rig, other } = two;
    const old = rig.tg.threadOf('main-tab');
    await go(two);
    const before = rig.tg.texts(old).length;
    await ask(rig, '/workspaces');
    await press(rig, 'Перейти: main');
    rig.service.refresh();
    await settle();
    assert.equal(other.view().state.kind, 'busy-window');
    assert.equal(rig.tg.topics.get(old), 'CC1 · ai-cyborg · main-tab');
    assert.equal(rig.tg.texts(old).length, before);
    assert.match(rig.tg.topics.get(rig.tg.threadOf('other-tab')) ?? '', /^⏸ /);
    await ask(rig, '/workspaces');
    rig.sessions.set(1, { lastAnswer: 'новое, пока бота не было' });
    await press(rig, 'Перейти: other');
    other.refresh();
    await settle();
    await ask(rig, '/workspaces');
    await press(rig, 'Перейти: main');
    rig.service.refresh();
    await settle();
    assert.match(rig.tg.texts(old).at(-1) ?? '', /новое, пока бота не было/);
  });

  it('кнопка удаляет темы других воркспейсов; вернулись - тема вкладки заводится снова', async (t) => {
    const two = await pair(t);
    const { rig } = two;
    const old = rig.tg.threadOf('main-tab');
    await go(two);
    await press(rig, 'Удалить темы других воркспейсов: 1');
    assert.equal(rig.tg.topics.has(old), false);
    assert.equal(rig.tg.topics.size, 2);
    assert.match(rig.tg.all(), /Удалено тем других воркспейсов: 1/);
    await ask(rig, '/workspaces');
    await press(rig, 'Перейти: main');
    rig.service.refresh();
    await settle();
    assert.notEqual(rig.tg.threadOf('main-tab'), old);
  });

  it('из прежней темы к её воркспейсу ведёт кнопка', async (t) => {
    const two = await pair(t);
    const { rig } = two;
    const old = rig.tg.threadOf('main-tab');
    await go(two);
    await ask(rig, 'а ты?', old);
    await press(rig, 'Перейти: main');
    rig.service.refresh();
    await settle();
    assert.equal(rig.service.view().state.kind, 'working');
    assert.equal(rig.tg.topics.get(old), 'CC1 · ai-cyborg · main-tab');
  });

  it('третье окно обещанного бота не перехватывает', async (t) => {
    const two = await pair(t);
    const { rig, other } = two;
    const third = rig.second(21, '/w/third.cyws', new FakeSessions());
    third.setEnabled(true);
    await ask(rig, '/workspaces');
    await press(rig, 'Перейти: other');
    third.refresh();
    rig.service.refresh();
    assert.equal(stateText(third.view().state), 'занят другим окном Cyborg: other');
    other.refresh();
    await settle();
    assert.equal(other.view().state.kind, 'working');
  });

  it('выбранное окно бота не взяло: он возвращается и говорит об этом', async (t) => {
    const { rig } = await pair(t);
    await ask(rig, '/workspaces');
    await press(rig, 'Перейти: other');
    assert.equal(rig.service.view().state.kind, 'busy-window');
    expire(rig);
    rig.service.refresh();
    await settle();
    assert.equal(rig.service.view().state.kind, 'working');
    assert.match(rig.tg.all(), /«other» бота не взял: снова отвечает «main»/);
    assert.equal([...rig.tg.topics.values()].some((name) => name.startsWith('⏸')), false);
  });

  it('закрытый воркспейс открывается на компьютере и получает бота', async (t) => {
    const { rig, other, theirs } = await pair(t);
    other.close();
    let again: TelegramService | undefined;
    const files: string[] = [];
    rig.workspaces.open = (...[file]: [string?]) => {
      files.push(file ?? '');
      again = rig.second(31, OTHER, theirs);
      return Promise.resolve(null);
    };
    await ask(rig, '/workspaces');
    await press(rig, 'Открыть: other');
    assert.deepEqual(files, [OTHER]);
    assert.equal(rig.tg.answers.at(-1), 'Открываю «other» на компьютере');
    await until(() => rig.service.view().state.kind === 'busy-window');
    again?.refresh();
    await settle();
    assert.equal(again?.view().state.kind, 'working');
    assert.match(rig.tg.all(), /Теперь отвечает воркспейс «other»/);
  });

  it('не открылся - причина в ответе на нажатие, бот остаётся', async (t) => {
    const { rig, other } = await pair(t);
    other.close();
    rig.workspaces.open = () => Promise.resolve('файла больше нет');
    await ask(rig, '/workspaces');
    await press(rig, 'Открыть: other');
    assert.equal(rig.tg.answers.at(-1), '«other» не открылся: файла больше нет');
    assert.equal(rig.service.view().state.kind, 'working');
  });

  it('бот в выбранном окне выключен после списка: перехода нет', async (t) => {
    const { rig, other } = await pair(t);
    await ask(rig, '/workspaces');
    other.setEnabled(false);
    await press(rig, 'Перейти: other');
    assert.equal(rig.tg.answers.at(-1), 'В «other» бот уже выключен');
    assert.equal(rig.service.view().state.kind, 'working');
  });

  it('окно закрыли: следующее говорит, кто отвечает, и чужих тем не заводит', async (t) => {
    const { rig, other } = await pair(t);
    rig.service.close();
    other.refresh();
    await settle();
    assert.match(rig.tg.all(), /Теперь отвечает воркспейс «other»[\s\S]*Окно воркспейса «main» закрыто либо бот в нём выключен/);
    assert.deepEqual([...rig.tg.topics.values()], ['✓ CC1 · ai-cyborg · main-tab']);
  });
});
