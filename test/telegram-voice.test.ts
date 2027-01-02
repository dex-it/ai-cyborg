import assert from 'node:assert/strict';
import { describe, it, type TestContext } from 'node:test';
import type { HumanMessage } from '../src/main/human-message';
import { TelegramError } from '../src/main/telegram/api';
import { bound, FakeSessions, OWNER, settle, STRANGER, until, type Rig } from './telegram-rig';

/** Вкладка 1 со своей темой. */
const talking = async (t: TestContext, options?: Parameters<typeof bound>[1]): Promise<Rig & { thread: number }> => {
  const rig = await bound(t, options);
  rig.sessions.add(1);
  rig.event('session:waiting', { id: 1, reason: 'Ход завершён, ждёт ответа' });
  await settle();
  rig.tg.messages.clear();
  return Object.assign(rig, { thread: rig.tg.threadOf('CC1') });
};
/** Сессия Cyborg, которая принимает всё. */
const cyborg = () => {
  const heard: string[] = [];
  const sayHuman = (text: string, message: HumanMessage): void => {
    heard.push(text);
    message.onState({ kind: 'sent' });
  };
  return { heard, dispatcher: { enabled: true, sayHuman, recall: () => true, topicBack: () => undefined } };
};
const said = (rig: Rig): string[] => rig.sessions.said.map((s) => s.text);
const COLOR = { question: 'Какой цвет?', header: 'Цвет', multiSelect: false, options: [{ label: 'Красный', description: '' }, { label: 'Синий', description: '' }] };

describe('голосовое уходит сессии текстом (FR-25001, FR-25003)', () => {
  it('в теме вкладки - вкладке, услышанное стоит рядом с исходом', async (t) => {
    const rig = await talking(t);
    rig.tg.push(rig.tg.voice('запусти <тесты>', { thread: rig.thread }));
    await settle();
    assert.deepEqual(said(rig), ['запусти <тесты>']);
    assert.match(rig.tg.all(), /^<b>Отправлено<\/b>[\s\S]*запусти &lt;тесты&gt;/);
    assert.equal(rig.tg.messages.size, 1);
    assert.deepEqual(rig.tg.labels(), []);
  });

  it('в общей теме - сессии Cyborg', async (t) => {
    const { dispatcher, heard } = cyborg();
    const rig = await bound(t, { dispatcher });
    rig.tg.push(rig.tg.voice('кто чем занят'));
    await settle();
    assert.deepEqual(heard, ['кто чем занят']);
    assert.match(rig.tg.all(), /Отправлено[\s\S]*кто чем занят/);
  });

  it('подпись идёт следом за распознанным', async (t) => {
    const rig = await talking(t);
    rig.tg.push(rig.tg.voice('посмотри PR', { thread: rig.thread, extra: { caption: '#160' } }));
    await settle();
    assert.deepEqual(said(rig), ['посмотри PR\n#160']);
  });

  it('голосом можно ответить на вопрос сессии', async (t) => {
    const rig = await talking(t);
    rig.sessions.set(1, { state: 'asking', reason: 'Просит разрешение' });
    const hook = rig.hook(1, { tool_name: 'AskUserQuestion', tool_input: { questions: [COLOR] } });
    await settle();
    rig.tg.clock = () => Date.now() + 2000;
    rig.tg.push(rig.tg.voice('зелёный', { thread: rig.thread }));
    await settle();
    assert.equal(hook.output?.hookSpecificOutput.decision.updatedInput.answers['Какой цвет?'], 'зелёный');
    assert.deepEqual(said(rig), []);
  });

  it('разрешение голосом не даётся', async (t) => {
    const rig = await talking(t);
    rig.sessions.reply = { kind: 'ask', reason: 'сессия ждёт разрешения' };
    const hook = rig.hook(1, { tool_name: 'Bash', tool_input: { command: 'rm -r build' } });
    await settle();
    rig.tg.push(rig.tg.voice('разреши', { thread: rig.thread }));
    await settle();
    assert.equal(hook.done, false);
  });

  it('чужое голосовое не скачивается', async (t) => {
    const rig = await talking(t);
    rig.tg.push(rig.tg.voice('открой вкладку', { from: STRANGER }));
    await settle();
    assert.deepEqual(rig.speech.started, []);
    assert.equal(rig.tg.messages.size, 0);
  });

  it('пересланное сначала показывается; своё пересланное - нет', async (t) => {
    const rig = await talking(t);
    rig.tg.push(rig.tg.voice('удали ветку', { thread: rig.thread, extra: { forward_origin: { type: 'user', sender_user: STRANGER } } }));
    await settle();
    assert.deepEqual(said(rig), []);
    assert.match(rig.tg.all(), /Голосовое переслано[\s\S]*удали ветку/);
    rig.tg.press('Отправить');
    await settle();
    assert.deepEqual(said(rig), ['удали ветку']);
    rig.tg.push(rig.tg.voice('своё', { thread: rig.thread, extra: { forward_origin: { type: 'user', sender_user: OWNER } } }));
    await settle();
    assert.deepEqual(said(rig), ['удали ветку', 'своё']);
  });
});

describe('чужие слова целиком (FR-25003)', () => {
  const foreign = { forward_origin: { type: 'user', sender_user: STRANGER } };
  const long = `${'слово '.repeat(800)}удали ветку`;

  it('длинное пересланное показано до кнопки полностью', async (t) => {
    const rig = await talking(t);
    rig.tg.push(rig.tg.voice(long, { thread: rig.thread, extra: foreign }));
    await settle();
    assert.match(rig.tg.all(), /удали ветку/);
    assert.match(rig.tg.all(), /Целиком - сообщением ниже/);
    assert.deepEqual(said(rig), []);
    rig.tg.press('Отправить');
    await settle();
    assert.deepEqual(said(rig), [long]);
  });

  it('невидимые знаки подписи видны и уходят такими же, какими показаны', async (t) => {
    const rig = await talking(t);
    const hidden = [...'rm'].map((ch) => String.fromCodePoint(0xe0000 + ch.charCodeAt(0))).join('');
    rig.tg.push(rig.tg.voice('смотри', { thread: rig.thread, extra: { ...foreign, caption: `лог${hidden}` } }));
    await settle();
    const shown = 'смотри\nлог\\u{e0072}\\u{e006d}';
    assert.ok(rig.tg.all().includes(shown));
    rig.tg.press('Отправить');
    await settle();
    assert.deepEqual(said(rig), [shown]);
  });

  it('показать не вышло - не отправить', async (t) => {
    const rig = await talking(t);
    rig.tg.intercept = (method, params) => {
      if (method === 'sendMessage' && /^слово/.test(params.text)) throw new TelegramError(400, 'Bad Request');
    };
    rig.tg.push(rig.tg.voice(long, { thread: rig.thread, extra: foreign }));
    await settle();
    assert.match(rig.tg.all(), /распознанное не показать целиком/);
    assert.deepEqual(rig.tg.labels(), []);
  });
});

describe('ход распознавания (FR-25002)', () => {
  it('запоздалое «Отменить» не снимает кнопок вопроса', async (t) => {
    const rig = await talking(t);
    rig.speech.hold = true;
    rig.tg.push(rig.tg.voice('a', { thread: rig.thread, extra: { forward_origin: { type: 'user', sender_user: STRANGER } } }));
    await settle();
    const message = [...rig.tg.messages.values()].find((m) => m.rows.length) as Parameters<typeof rig.tg.pressData>[1];
    const cancel = message.rows[0][0].callback_data as string;
    rig.speech.heard('чужое');
    await settle();
    rig.tg.pressData(cancel, message);
    await settle();
    assert.deepEqual(rig.tg.labels(), ['Отправить', 'Отбросить']);
    rig.tg.press('Отправить');
    await settle();
    assert.deepEqual(said(rig), ['чужое']);
  });

  it('бот перешёл в другой воркспейс: новый называет голосовое недоставленным', async (t) => {
    const rig = await talking(t);
    rig.speech.hold = true;
    rig.tg.push(rig.tg.voice('a', { thread: rig.thread, duration: 72 }));
    await settle();
    const other = rig.second(9, '/w/other.cyws', new FakeSessions());
    other.setEnabled(true);
    await settle();
    rig.service.setEnabled(false);
    other.start();
    await until(() => /Не доставлено: [\s\S]*Голосовое, 1:12/.test(rig.tg.all()));
    assert.equal(rig.speech.aborted, 1);
    assert.deepEqual(said(rig), []);
  });

  it('написанное следом ждёт голосовое своей темы, другие темы - нет', async (t) => {
    const rig = await talking(t);
    rig.sessions.add(2);
    rig.event('session:waiting', { id: 2, reason: 'Ход завершён, ждёт ответа' });
    await settle();
    rig.speech.hold = true;
    rig.tg.push(rig.tg.voice('a', { thread: rig.thread }), rig.tg.message('второе', { thread: rig.thread }), rig.tg.message('другой', { thread: rig.tg.threadOf('CC2') }));
    await settle();
    assert.deepEqual(said(rig), ['другой']);
    assert.match(rig.tg.all(), /Распознаю голосовое/);
    rig.speech.heard('первое');
    await settle();
    assert.deepEqual(said(rig), ['другой', 'первое', 'второе']);
  });

  it('«Отменить» снимает голосовое, следующее идёт дальше', async (t) => {
    const rig = await talking(t);
    rig.speech.hold = true;
    rig.tg.push(rig.tg.voice('a', { thread: rig.thread }), rig.tg.message('текст', { thread: rig.thread }));
    await settle();
    rig.tg.press('Отменить');
    await settle();
    assert.equal(rig.speech.aborted, 1);
    assert.match(rig.tg.all(), /Отменено/);
    assert.deepEqual(said(rig), ['текст']);
  });

  it('вопрос закрылся, пока шло распознавание, - переспрос один раз', async (t) => {
    const rig = await talking(t);
    rig.sessions.set(1, { state: 'asking', reason: 'Просит разрешение' });
    rig.hook(1, { tool_name: 'AskUserQuestion', tool_input: { questions: [COLOR] } });
    await settle();
    rig.speech.hold = true;
    rig.tg.push(rig.tg.voice('a', { thread: rig.thread }));
    await settle();
    rig.tg.press('Синий');
    await settle();
    rig.speech.heard('красный');
    await settle();
    assert.deepEqual(said(rig), []);
    assert.match(rig.tg.all(), /Вопрос уже закрыт[\s\S]*красный/);
    rig.tg.press('Отправить');
    await settle();
    assert.deepEqual(said(rig), ['красный']);
  });

  it('бот закрылся во время распознавания: после запуска спрашивает и распознаёт заново', async (t) => {
    const { dispatcher, heard } = cyborg();
    const rig = await bound(t, { dispatcher });
    rig.speech.hold = true;
    rig.tg.push(rig.tg.voice('повтор', { duration: 72 }));
    await settle();
    rig.restart();
    await settle();
    assert.equal(rig.speech.aborted, 1);
    assert.match(rig.tg.all(), /Сообщение не дошло[\s\S]*Голосовое, 1:12/);
    assert.deepEqual(heard, []);
    rig.speech.hold = false;
    rig.tg.press('Отправить');
    await settle();
    assert.deepEqual(heard, ['повтор']);
  });

  it('старше двух минут - сначала вопрос, распознавание после «Отправить»', async (t) => {
    const rig = await talking(t);
    rig.tg.push(rig.tg.voice('поздно', { thread: rig.thread, ageS: 600 }));
    await settle();
    assert.deepEqual(rig.speech.started, []);
    assert.match(rig.tg.all(), /больше двух минут назад[\s\S]*Голосовое, 0:09/);
    rig.tg.press('Отправить');
    await settle();
    assert.deepEqual(said(rig), ['поздно']);
  });
});

describe('голосовое не распознать (FR-25004)', () => {
  it('не установлено, длинное, большое: причина без скачивания', async (t) => {
    const rig = await talking(t);
    rig.tg.push(rig.tg.voice('a', { thread: rig.thread, duration: 301 }), rig.tg.voice('b', { thread: rig.thread, extra: { voice: { file_id: 'b', duration: 9, file_size: 21 * 1024 * 1024 } } }));
    await settle();
    rig.speech.trouble = 'распознавание голоса не установлено';
    rig.tg.push(rig.tg.voice('c', { thread: rig.thread }));
    await settle();
    assert.match(rig.tg.all(), /длиннее 5 минут[\s\S]*больше 20 МБ[\s\S]*Не доставлено: распознавание голоса не установлено/);
    assert.deepEqual(rig.speech.started, []);
  });

  it('тишина и обрыв скачивания: в сессию не уходит ничего', async (t) => {
    const rig = await talking(t);
    rig.speech.hold = true;
    rig.tg.push(rig.tg.voice('a', { thread: rig.thread }));
    await settle();
    rig.speech.failed('речи в записи не слышно');
    await settle();
    assert.match(rig.tg.all(), /Не доставлено: речи в записи не слышно/);
    rig.tg.intercept = (method) => {
      if (method === 'getFile') throw new Error('нет связи с Telegram');
    };
    rig.tg.push(rig.tg.voice('b', { thread: rig.thread }));
    await settle();
    assert.match(rig.tg.all(), /Не доставлено: нет связи с Telegram/);
    assert.deepEqual(said(rig), []);
  });

  it('вкладка закрыта - не распознаётся', async (t) => {
    const rig = await talking(t);
    rig.sessions.list.delete(1);
    rig.event('session:exit', { id: 1, exitCode: 0 });
    await settle();
    rig.tg.push(rig.tg.voice('a', { thread: rig.thread }));
    await settle();
    assert.deepEqual(rig.speech.started, []);
    assert.match(rig.tg.all(), /Не доставлено: вкладка закрыта/);
  });
});
