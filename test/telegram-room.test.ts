import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { HumanState } from '../src/main/human-message';
import { bound, settle, type Rig } from './telegram-rig';

const DONE = 'Ход завершён, ждёт ответа';
const wait = async (rig: Rig, id = 1, reason = DONE): Promise<void> => {
  rig.event('session:waiting', { id, reason });
  await settle();
};
const activity = async (rig: Rig, id: number, state: 'working' | 'waiting' | 'asking', event = 'UserPromptSubmit'): Promise<void> => {
  rig.event('session:activity', { id, event });
  rig.sessions.set(id, { state });
  await settle();
};
/** Вкладка 1 со своей темой. */
const talking = async (t: Parameters<typeof bound>[0]): Promise<Rig & { thread: number }> => {
  const rig = await bound(t);
  rig.sessions.add(1);
  await wait(rig);
  rig.tg.messages.clear();
  return Object.assign(rig, { thread: rig.tg.threadOf('CC1') });
};

describe('темы вкладок (FR-23004)', () => {
  it('тема появляется с первым сообщением, названа номером, проектом и репозиторием либо задачей', async (t) => {
    const rig = await bound(t);
    rig.sessions.add(7, { lastAnswer: 'готово' });
    rig.sessions.add(8, { ref: '#105' });
    assert.equal(rig.tg.topics.size, 0);
    await wait(rig, 7);
    await wait(rig, 8);
    assert.deepEqual([...rig.tg.topics.values()], ['CC7 · ai-cyborg · api', 'CC8 · ai-cyborg · #105']);
    rig.sessions.set(7, { ref: '#200' });
    rig.event('session:task', { id: 7 });
    await settle();
    assert.equal(rig.tg.topics.get(rig.tg.threadOf('CC7')), 'CC7 · ai-cyborg · #200');
  });

  it('закрытая вкладка: слово в теме, «✓» и «Удалить тему»; удаляет только кнопка', async (t) => {
    const rig = await talking(t);
    rig.sessions.list.delete(1);
    rig.event('session:exit', { id: 1, exitCode: 129 });
    await settle();
    assert.match(rig.tg.topics.get(rig.thread) ?? '', /^✓ CC1/);
    assert.match(rig.tg.texts(rig.thread).join(), /Вкладка закрыта/);
    rig.tg.push(rig.tg.message('привет', { thread: rig.thread }));
    await settle();
    assert.match(rig.tg.texts(rig.thread).join(), /Не доставлено: вкладка закрыта/);
    rig.tg.press('Удалить тему');
    await settle();
    assert.equal(rig.tg.topics.size, 0);
  });

  it('после перезапуска номер повторяется, тема - нет: прежняя помечена, «Удалить тему» работает', async (t) => {
    const rig = await talking(t);
    rig.restart();
    await settle();
    assert.match(rig.tg.topics.get(rig.thread) ?? '', /✓/);
    rig.sessions.add(1, { lastAnswer: 'новая' });
    await wait(rig);
    assert.equal(rig.tg.topics.size, 2);
    rig.tg.press('Удалить тему');
    await settle();
    assert.equal(rig.tg.topics.size, 1);
  });

  it('вернувшаяся удалённая сессия сохраняет тему; удалённая в Telegram тема заводится заново', async (t) => {
    const rig = await bound(t);
    rig.sessions.add(1, { host: 'dev1' });
    await wait(rig);
    const thread = rig.tg.threadOf('CC1');
    rig.restart();
    await settle();
    assert.doesNotMatch(rig.tg.topics.get(thread) ?? '', /✓/);
    rig.service.sessionEvent('session:waiting', { id: 1, reason: DONE });
    await settle();
    assert.equal(rig.tg.topics.size, 1);
    rig.tg.topics.delete(thread);
    await activity(rig, 1, 'working');
    rig.sessions.set(1, { state: 'waiting' });
    rig.service.sessionEvent('session:waiting', { id: 1, reason: DONE });
    await settle();
    assert.equal(rig.tg.topics.size, 1);
    assert.notEqual(rig.tg.threadOf('CC1'), thread);
  });
});

describe('сообщения о сессиях (FR-23005, NFR-23003)', () => {
  it('причина и конец ответа не длиннее 600 символов; «Показать полностью» присылает свой ответ', async (t) => {
    const rig = await bound(t);
    rig.sessions.add(1, { lastAnswer: `начало ${'слово '.repeat(200)}конец` });
    await wait(rig);
    const [text] = rig.tg.texts(rig.tg.threadOf('CC1'));
    assert.match(text, /^<b>Ход завершён, ждёт ответа<\/b>/);
    assert.match(text, /конец$/);
    assert.doesNotMatch(text, /начало/);
    assert.ok(text.length < 700);
    rig.sessions.set(1, { lastAnswer: 'другой ответ' });
    rig.tg.press('Показать полностью');
    await settle();
    assert.match(rig.tg.all(), /начало/);
  });

  it('«Только причина»: ни текста, ни кнопки', async (t) => {
    const rig = await bound(t);
    rig.service.setSettings({ content: 'reason', when: 'always' });
    rig.sessions.add(1, { lastAnswer: 'секрет '.repeat(200) });
    await wait(rig);
    assert.equal(rig.tg.all(), `<b>${DONE}</b>`);
    assert.deepEqual(rig.tg.labels(), []);
  });

  it('новая сессия не началась: сообщение в её теме; человек за компьютером ответил сам - не уходит', async (t) => {
    t.mock.timers.enable({ apis: ['setInterval'] });
    const rig = await bound(t);
    rig.sessions.add(1, { state: 'starting' });
    rig.event('session:stalled', { id: 1 });
    await settle();
    assert.match(rig.tg.texts(rig.tg.threadOf('CC1')).join(), /Сессия не началась: .*доверии к папке\. Ответь в окне Cyborg/);
    rig.ports.awayNow = false;
    rig.sessions.add(2, { state: 'starting' });
    rig.sessions.add(3, { state: 'starting' });
    rig.event('session:stalled', { id: 2 });
    rig.event('session:stalled', { id: 3 });
    await activity(rig, 2, 'waiting');
    rig.ports.awayNow = true;
    t.mock.timers.tick(5000);
    await settle();
    assert.deepEqual([...rig.tg.topics.values()].map((name) => name.slice(0, 3)), ['CC1', 'CC3']);
  });

  it('человек за компьютером: сообщение ждёт его ухода; ответил раньше - не уходит', async (t) => {
    t.mock.timers.enable({ apis: ['setInterval'] });
    const rig = await bound(t, { away: false });
    rig.sessions.add(1, { lastAnswer: 'первая' });
    rig.sessions.add(2, { lastAnswer: 'вторая' });
    await wait(rig, 1);
    await wait(rig, 2);
    t.mock.timers.tick(5000);
    await settle();
    assert.equal(rig.tg.all(), '');
    await activity(rig, 1, 'working');
    rig.ports.awayNow = true;
    t.mock.timers.tick(5000);
    await settle();
    assert.match(rig.tg.all(), /вторая/);
    assert.doesNotMatch(rig.tg.all(), /первая/);
    t.mock.timers.tick(20_000);
    await settle();
    assert.equal(rig.tg.messages.size, 1, 'одно ожидание - одно сообщение');
  });

  it('система молчит о простое - сразу, и окно об этом знает', async (t) => {
    const rig = await bound(t, { away: null });
    rig.sessions.add(1);
    await wait(rig);
    assert.equal(rig.tg.messages.size, 1);
    assert.equal(rig.service.view().idleKnown, false);
  });

  it('вопрос, разрешение и лимит: только причина, без прежнего ответа; повтор того же ожидания - одно сообщение', async (t) => {
    const rig = await bound(t);
    rig.sessions.add(1, { state: 'asking', reason: 'Просит разрешение', lastAnswer: 'старый ответ' });
    await wait(rig, 1, 'Просит разрешение');
    await wait(rig, 1, 'Просит разрешение');
    assert.equal(rig.tg.all(), '<b>Просит разрешение: ответь в окне Cyborg</b>');
    await activity(rig, 1, 'working', 'PostToolUse');
    rig.sessions.set(1, { state: 'asking' });
    await wait(rig, 1, 'Просит разрешение');
    assert.equal(rig.tg.messages.size, 2);
  });

  it('итог report_done и ненулевой код завершения', async (t) => {
    const rig = await bound(t);
    rig.sessions.add(1, { state: 'working' });
    rig.event('session:report', { id: 1, text: 'done: готово', full: 'Итог целиком' });
    await settle();
    assert.match(rig.tg.all(), /done: готово[\s\S]*Итог целиком/);
    rig.service.setSettings({ content: 'reason', when: 'always' });
    rig.event('session:report', { id: 1, text: 'done: секрет', full: 'Секрет целиком' });
    await settle();
    assert.match(rig.tg.all(), /Сессия сдала итог/);
    assert.doesNotMatch(rig.tg.all(), /[Сс]екрет/);
    rig.service.setSettings({ content: 'answer', when: 'always' });
    rig.sessions.add(2, { lastAnswer: 'последнее' });
    rig.sessions.set(2, { state: 'exited', exitCode: 3 });
    rig.event('session:exit', { id: 2, exitCode: 3 });
    await settle();
    const thread = rig.tg.threadOf('CC2');
    assert.match(rig.tg.topics.get(thread) ?? '', /✓/);
    assert.match(rig.tg.texts(thread).join(), /завершилась с кодом 3[\s\S]*последнее/);
  });
});

describe('текст человека в теме (FR-23006)', () => {
  const states: [string, HumanState, RegExp][] = [
    ['принят', { kind: 'sent' }, /Отправлено/],
    ['не подтверждён', { kind: 'unconfirmed' }, /Не подтверждено, проверь окно/],
    ['отказ', { kind: 'failed', reason: 'сессия ещё запускается' }, /Не доставлено: сессия ещё запускается/],
  ];
  for (const [name, state, expected] of states) {
    it(`исход: ${name}`, async (t) => {
      const rig = await talking(t);
      rig.sessions.reply = state;
      rig.tg.push(rig.tg.message('сделай так', { thread: rig.thread }));
      await settle();
      assert.deepEqual(rig.sessions.said.map(({ id, text }) => [id, text]), [[1, 'сделай так']]);
      assert.match(rig.tg.texts(rig.thread).join(), expected);
    });
  }

  it('очередь: «Отозвать», затем исход в том же сообщении', async (t) => {
    const rig = await talking(t);
    rig.sessions.reply = { kind: 'queued' };
    rig.tg.push(rig.tg.message('раз', { thread: rig.thread }), rig.tg.message('два', { thread: rig.thread }));
    await settle();
    assert.deepEqual(rig.tg.labels(), ['Отозвать', 'Отозвать']);
    rig.tg.press('Отозвать');
    await settle();
    assert.deepEqual(rig.tg.texts(rig.thread), ['<b>В очереди: сессия работает</b>', '<b>Отозвано</b>']);
    rig.sessions.said[0].message.onState({ kind: 'failed', reason: 'вкладка закрыта' });
    await settle();
    assert.deepEqual(rig.tg.texts(rig.thread)[0], '<b>Не доставлено: вкладка закрыта</b>');
    assert.deepEqual(rig.tg.labels(), []);
  });

  it('черновик: «Отправить всё равно» отправляет с разрешением человека; двойное нажатие - один раз', async (t) => {
    const rig = await talking(t);
    rig.sessions.reply = { kind: 'draft' };
    rig.tg.push(rig.tg.message('да', { thread: rig.thread }));
    await settle();
    assert.match(rig.tg.all(), /в терминале начат ввод/);
    rig.sessions.reply = { kind: 'sent' };
    rig.tg.press('Отправить всё равно');
    rig.tg.press('Отправить всё равно');
    await settle();
    assert.deepEqual(rig.sessions.said.map((s) => s.message.force), [false, true]);
    assert.ok(rig.tg.answers.includes('Уже неактуально'));
    assert.match(rig.tg.all(), /Отправлено/);
  });

  it('сессия спросила, пока текст ждал, - переспрос', async (t) => {
    const rig = await talking(t);
    rig.sessions.reply = { kind: 'queued' };
    rig.tg.push(rig.tg.message('да', { thread: rig.thread }));
    await settle();
    rig.sessions.said[0].message.onState({ kind: 'ask', reason: 'сессия ждёт человека: просит разрешение' });
    await settle();
    assert.match(rig.tg.all(), /Не отправлено: сессия ждёт человека/);
    rig.sessions.reply = { kind: 'sent' };
    rig.tg.press('Отправить');
    await settle();
    assert.equal(rig.sessions.said.length, 2);
  });

  it('команды Claude Code и не текст - отказ', async (t) => {
    const rig = await talking(t);
    rig.tg.push(...['/clear', '!rm', '# память', undefined].map((text) => rig.tg.message(text, { thread: rig.thread })));
    await settle();
    assert.deepEqual(rig.sessions.said, []);
    assert.equal(rig.tg.texts(rig.thread).filter((x) => /Не доставлено/.test(x)).length, 4);
  });

  it('очередь через перезапуск: исход неизвестен - спрашивает либо говорит, что не дошло', async (t) => {
    const rig = await talking(t);
    rig.sessions.reply = { kind: 'queued' };
    rig.tg.push(rig.tg.message('не потеряйся', { thread: rig.thread }));
    await settle();
    rig.sessions.list.clear();
    rig.tg.messages.clear();
    rig.restart();
    await settle();
    assert.match(rig.tg.all(), /Не доставлено: вкладка закрыта[\s\S]*не потеряйся/);
    rig.tg.messages.clear();
    rig.restart(3);
    await settle();
    assert.equal(rig.tg.all(), '');
    assert.equal(rig.sessions.said.length, 1);
  });
});

describe('запоздавшее и устаревшее (FR-23011)', () => {
  it('до двух минут уходит, старше - спрашивает; пачка - одним перечнем', async (t) => {
    const rig = await talking(t);
    rig.tg.push(rig.tg.message('свежее', { thread: rig.thread, ageS: 100 }), rig.tg.message('старое 1', { thread: rig.thread, ageS: 130 }), rig.tg.message('старое 2', { thread: rig.thread, ageS: 125 }));
    await settle();
    assert.deepEqual(rig.sessions.said.map((s) => s.text), ['свежее']);
    assert.equal(rig.tg.texts(rig.thread).filter((x) => /старое 1[\s\S]*старое 2/.test(x)).length, 1);
    rig.tg.press('Отправить');
    await settle();
    assert.deepEqual(rig.sessions.said.map((s) => s.text), ['свежее', 'старое 1', 'старое 2']);
  });

  it('«Отбросить» и кнопка после перезапуска', async (t) => {
    const rig = await talking(t);
    rig.tg.push(rig.tg.message('старое', { thread: rig.thread, ageS: 600 }));
    await settle();
    rig.tg.press('Отбросить');
    await settle();
    assert.match(rig.tg.all(), /Отброшено/);
    rig.tg.push(rig.tg.message('ещё', { thread: rig.thread, ageS: 600 }));
    await settle();
    rig.restart();
    await settle();
    rig.tg.press('Отправить');
    await settle();
    assert.deepEqual(rig.sessions.said, []);
    assert.ok(rig.tg.answers.includes('Уже неактуально'));
    assert.ok(!rig.tg.labels().includes('Отправить'));
  });

  it('«Показать полностью» после перезапуска: «Текст больше не доступен»', async (t) => {
    const rig = await bound(t);
    rig.sessions.add(1, { lastAnswer: 'слово '.repeat(300) });
    await wait(rig);
    rig.restart();
    await settle();
    rig.tg.press('Показать полностью');
    await settle();
    assert.ok(rig.tg.answers.includes('Текст больше не доступен'));
  });
});

describe('общая тема (FR-23010)', () => {
  it('/sessions: вкладки с состоянием, ссылка на тему либо её создание', async (t) => {
    const rig = await talking(t);
    rig.sessions.add(2, { ref: '#9', state: 'asking', reason: 'Задаёт вопрос' });
    rig.tg.push(rig.tg.message('/sessions'));
    await settle();
    const [text] = rig.tg.texts(undefined);
    assert.match(text, /CC1 · ai-cyborg · api - ждёт ответа\nCC2 · ai-cyborg · #9 - задаёт вопрос/);
    const link = [...rig.tg.messages.values()].flatMap((m) => m.rows.flat()).find((k) => k.url);
    assert.equal(link?.url, `https://t.me/my_cyborg_bot/${rig.thread}`);
    rig.tg.press('CC2 +');
    await settle();
    assert.ok(rig.tg.threadOf('CC2'));
    assert.match(rig.tg.texts(rig.tg.threadOf('CC2')).join(), /Тема вкладки CC2/);
    assert.deepEqual(rig.tg.labels(), ['CC1', 'CC2', 'Воркспейсы']);
  });

  it('/help, прочий текст и тема, созданная не ботом', async (t) => {
    const rig = await bound(t);
    rig.tg.push(rig.tg.message('/help'), rig.tg.message('сделай всё'));
    await settle();
    assert.match(rig.tg.texts(undefined).join(), /\/sessions[\s\S]*включи сессию Cyborg/);
    rig.tg.topics.set(42, 'своя');
    rig.tg.push(rig.tg.message('раз', { thread: 42 }), rig.tg.message('два', { thread: 42 }));
    await settle();
    rig.tg.push(rig.tg.message('три', { thread: 42 }));
    await settle();
    assert.equal(rig.tg.texts(42).length, 1);
    assert.deepEqual(rig.sessions.said, []);
  });
});
