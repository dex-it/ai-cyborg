import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { stateText } from '../src/shared/telegram';
import { TelegramApi, TelegramError, type Fetch } from '../src/main/telegram/api';
import { bound, OWNER, settle, STRANGER, telegramRig, TOKEN } from './telegram-rig';

const reply = (status: number, body: unknown, date = new Date().toUTCString()): Awaited<ReturnType<Fetch>> => ({ status, headers: { get: (name) => (name === 'date' ? date : null) }, text: async () => (typeof body === 'string' ? body : JSON.stringify(body)), arrayBuffer: async () => (body instanceof ArrayBuffer ? body : new ArrayBuffer(0)) });
const rejection = async (run: Promise<unknown>): Promise<TelegramError> => run.then(() => assert.fail('ошибки нет'), (e) => e);

describe('вызовы Bot API', () => {
  it('ходит только на api.telegram.org и разбирает ответ', async () => {
    const urls: string[] = [];
    const api = new TelegramApi(TOKEN, async (url) => {
      urls.push(url);
      return reply(200, { ok: true, result: { id: 1 } });
    });
    assert.deepEqual(await api.call('getMe'), { id: 1 });
    assert.deepEqual(urls, [`https://api.telegram.org/bot${TOKEN}/getMe`]);
  });

  it('ошибка сети и отказ не несут токена и адреса (NFR-23002)', async () => {
    const network = await rejection(new TelegramApi(TOKEN, () => Promise.reject(new Error(`connect https://api.telegram.org/bot${TOKEN}/getMe failed ${TOKEN}`))).call('getMe'));
    assert.equal(network.code, 0);
    assert.equal(network.transient, true);
    assert.doesNotMatch(String(network.stack) + JSON.stringify(network), new RegExp(TOKEN));
    const refused = await rejection(new TelegramApi(TOKEN, async () => reply(400, { ok: false, description: `bad ${TOKEN}` })).call('getMe'));
    assert.doesNotMatch(refused.message, new RegExp(TOKEN));
  });

  it('просьба подождать и ответ не JSON', async () => {
    const wait = await rejection(new TelegramApi(TOKEN, async () => reply(429, { ok: false, description: 'Too Many Requests', parameters: { retry_after: 7 } })).call('sendMessage'));
    assert.deepEqual([wait.code, wait.retryAfterMs, wait.transient], [429, 7000, true]);
    assert.equal((await rejection(new TelegramApi(TOKEN, async () => reply(502, '<html>')).call('getMe'))).transient, true);
  });

  it('файл скачивается по пути из getFile, ошибка не несёт токена (FR-25001, NFR-25002)', async () => {
    const urls: string[] = [];
    const api = new TelegramApi(TOKEN, async (url, { method }) => {
      urls.push(`${method} ${url}`);
      return url.endsWith('/getFile') ? reply(200, { ok: true, result: { file_path: 'voice/file_1.oga' } }) : reply(200, new Uint8Array([1, 2, 3]).buffer);
    });
    assert.deepEqual([...(await api.download('id', new AbortController().signal))], [1, 2, 3]);
    assert.equal(urls[1], `GET https://api.telegram.org/file/bot${TOKEN}/voice/file_1.oga`);
    const broken = (path: string) => new TelegramApi(TOKEN, async (url) => (url.endsWith('/getFile') ? reply(200, { ok: true, result: { file_path: path } }) : reply(404, `нет ${TOKEN}`)));
    for (const path of ['voice/1.oga', '../getMe', 'a?b']) {
      const error = await rejection(broken(path).download('id', new AbortController().signal));
      assert.match(error.message, /не отдал файл/);
      assert.doesNotMatch(error.message, new RegExp(TOKEN));
    }
  });

  it('обрыв скачивания повторяется, отмена - нет', async () => {
    let calls = 0;
    const api = new TelegramApi(TOKEN, async (url, { signal }) => {
      signal.throwIfAborted();
      if (url.endsWith('/getFile')) return reply(200, { ok: true, result: { file_path: 'voice/1.oga' } });
      if (++calls === 1) throw new Error('обрыв');
      return reply(200, new Uint8Array([7]).buffer);
    });
    assert.deepEqual([...(await api.download('id', new AbortController().signal))], [7]);
    await rejection(api.download('id', AbortSignal.abort()));
    assert.equal(calls, 2);
  });

  it('отмена не ждёт паузы, которую просит Telegram (FR-25002)', async () => {
    const api = new TelegramApi(TOKEN, async () => reply(429, { ok: false, description: 'Too Many Requests', parameters: { retry_after: 3600 } }));
    await assert.rejects(api.download('id', AbortSignal.timeout(20)), { name: 'AbortError' });
  });

  it('часы берутся из ответа Telegram', async () => {
    const api = new TelegramApi(TOKEN, async () => reply(200, { ok: true, result: true }, new Date(Date.now() - 3600_000).toUTCString()));
    await api.call('getMe');
    assert.ok(Math.abs(api.now() - (Date.now() - 3600_000)) < 2000);
  });
});

describe('подключение бота (FR-23001, NFR-23002)', () => {
  it('до подключения бота нет, обращений к Telegram нет', async (t) => {
    const { service, tg } = telegramRig(t);
    service.start();
    await settle();
    assert.equal(stateText(service.view().state), 'не подключён');
    assert.deepEqual(tg.calls, []);
  });

  it('верный токен: имя бота, темы включены, код на экране, состояние «ждёт привязки»', async (t) => {
    const { service, tg, userData } = telegramRig(t);
    service.start();
    const view = await service.setToken(` ${TOKEN}\n`);
    assert.deepEqual(view.bot, { name: 'Cyborg', username: 'my_cyborg_bot' });
    assert.match(view.code?.value ?? '', /^[A-Z2-9]{8}$/);
    await settle();
    assert.equal(stateText(service.view().state), 'ждёт привязки');
    assert.deepEqual(tg.calls.find((c) => c.method === 'setMySettings')?.params, { has_topics_enabled: true, allows_users_to_create_topics: false });
    for (const file of fs.readdirSync(userData)) assert.ok(!fs.readFileSync(path.join(userData, file)).includes(TOKEN), file);
    assert.equal(fs.statSync(path.join(userData, 'telegram-token.bin')).mode & 0o777, 0o600);
    assert.ok(!JSON.stringify(service.view()).includes(TOKEN));
  });

  it('темы включены заранее и человек может их создавать: бот запрещает, иначе общая тема закрыта для письма', async (t) => {
    const { service, tg } = telegramRig(t);
    Object.assign(tg.me, { has_topics_enabled: true, allows_users_to_create_topics: true });
    service.start();
    await service.setToken(TOKEN);
    await settle();
    assert.equal(tg.me.allows_users_to_create_topics, false);
    assert.equal(stateText(service.view().state), 'ждёт привязки');
  });

  it('неверный токен назван и не сохранён', async (t) => {
    const { service, tg, userData } = telegramRig(t);
    service.start();
    tg.intercept = () => {
      throw new TelegramError(401, 'Unauthorized');
    };
    await assert.rejects(service.setToken(TOKEN), /не признал токен/);
    await assert.rejects(service.setToken('привет'), /не токен бота/);
    assert.equal(service.view().bot, null);
    assert.ok(!fs.existsSync(path.join(userData, 'telegram-token.bin')));
  });

  it('без хранилища секретов токен не сохраняется и не проверяется', async (t) => {
    const { service, tg } = telegramRig(t, { available: false });
    service.start();
    await assert.rejects(service.setToken(TOKEN), /хранилища секретов/);
    assert.match(service.view().storageProblem ?? '', /хранилища секретов/);
    assert.deepEqual(tg.calls, []);
  });

  it('темы не включились - бот не работает и говорит, что сделать в BotFather', async (t) => {
    const { service, tg } = telegramRig(t);
    service.start();
    tg.intercept = (method) => {
      if (method === 'setMySettings') throw new TelegramError(400, 'Bad Request');
    };
    await service.setToken(TOKEN);
    await settle();
    assert.match(stateText(service.view().state), /BotFather/);
  });

  it('токен другого бота снимает привязку, новый токен того же - нет; удаление снимает всё', async (t) => {
    const rig = await bound(t);
    rig.sessions.add(1);
    rig.event('session:waiting', { id: 1, reason: 'Ход завершён, ждёт ответа' });
    await settle();
    await rig.service.setToken('123456789:BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB');
    await settle();
    assert.equal(rig.service.view().owner?.id, OWNER.id);
    rig.sessions.add(1, { lastAnswer: 'ещё' });
    rig.event('session:waiting', { id: 1, reason: 'Ход завершён, ждёт ответа' });
    await settle();
    assert.equal(rig.tg.topics.size, 1, 'тема та же');
    rig.tg.me = { ...rig.tg.me, id: 501 };
    const view = await rig.service.setToken(TOKEN);
    assert.equal(view.owner, null);
    assert.ok(view.code);
    const cleared = rig.service.clearToken();
    assert.deepEqual([cleared.bot, cleared.owner, cleared.enabled, stateText(cleared.state)], [null, null, false, 'не подключён']);
    assert.ok(!fs.readdirSync(rig.userData).some((f) => /token|state/.test(f)));
  });

  it('выключенный бот молчит и к Telegram не обращается', async (t) => {
    const rig = await bound(t);
    rig.service.setEnabled(false);
    rig.tg.calls.length = 0;
    rig.sessions.add(1);
    rig.event('session:waiting', { id: 1, reason: 'Ход завершён, ждёт ответа' });
    await settle();
    assert.deepEqual(rig.tg.calls, []);
    assert.equal(stateText(rig.service.view().state), 'выключен');
  });
});

describe('привязка (FR-23002)', () => {
  const waiting = async (t: Parameters<typeof telegramRig>[0]) => {
    const rig = telegramRig(t);
    rig.service.start();
    await rig.service.setToken(TOKEN);
    await settle();
    return { ...rig, code: rig.service.view().code?.value ?? '' };
  };

  it('верный код привязывает по числовому идентификатору, второй раз не годится', async (t) => {
    const { tg, service, code } = await waiting(t);
    tg.push(tg.message(`/start ${code.toLowerCase()}`));
    await settle();
    assert.deepEqual(service.view().owner, { id: OWNER.id, name: 'Аня' });
    assert.match(tg.all(), /Привязано/);
    tg.push(tg.message(code, { from: STRANGER }));
    await settle();
    assert.equal(service.view().owner?.id, OWNER.id);
    assert.equal(service.view().droppedToday, 1);
  });

  it('пять неверных попыток гасят код, на них нет ответа; новый выдаёт окно', async (t) => {
    const { tg, service, code } = await waiting(t);
    tg.push(tg.message('/start'), ...Array.from({ length: 5 }, (_, i) => tg.message(`WRONG${i}`)));
    await settle();
    tg.push(tg.message(code));
    await settle();
    assert.equal(service.view().owner, null);
    assert.equal(service.view().code, null);
    assert.equal(tg.all(), '');
    tg.push(tg.message(service.newCode().code?.value));
    await settle();
    assert.equal(service.view().owner?.id, OWNER.id);
  });

  it('код из группы и просроченный код не принимаются', async (t) => {
    const { tg, service, code } = await waiting(t);
    tg.push(tg.message(code, { chat: { id: -100, type: 'supergroup' } }));
    await settle();
    assert.equal(service.view().owner, null);
    t.mock.timers.enable({ apis: ['Date'], now: Date.now() + 11 * 60_000 });
    assert.equal(service.view().code, null);
    tg.push(tg.message(code));
    await settle();
    assert.equal(service.view().owner, null);
  });

  it('неотправленное прежнему человеку после «Отвязать» не уходит', async (t) => {
    const rig = await bound(t);
    rig.tg.intercept = (method) => {
      if (method === 'createForumTopic') throw new TelegramError(429, 'Too Many Requests', 20);
    };
    rig.sessions.add(1, { lastAnswer: 'ответ' });
    rig.event('session:waiting', { id: 1, reason: 'Готово' });
    await settle();
    rig.service.unbind();
    rig.tg.intercept = () => undefined;
    await new Promise((resolve) => setTimeout(resolve, 60));
    assert.doesNotMatch(rig.tg.all(), /ответ/);
  });

  it('«Отвязать» выдаёт новый код, прежний человек больше не исполняется', async (t) => {
    const rig = await bound(t);
    const view = rig.service.unbind();
    assert.equal(view.owner, null);
    assert.ok(view.code);
    rig.tg.push(rig.tg.message('/sessions'));
    await settle();
    assert.equal(rig.tg.all(), '');
  });
});

describe('допуск (NFR-23001)', () => {
  it('чужой, группа, бот и чужое нажатие отброшены без ответа, текст не записан', async (t) => {
    const rig = await bound(t);
    rig.sessions.add(1);
    rig.event('session:waiting', { id: 1, reason: 'Ход завершён, ждёт ответа' });
    await settle();
    const thread = rig.tg.threadOf('CC1');
    const before = rig.tg.calls.length;
    rig.tg.push(
      rig.tg.message('чужой секрет', { from: STRANGER, thread }),
      rig.tg.message('из группы', { chat: { id: -5, type: 'group' } }),
      rig.tg.message('бот', { from: { ...OWNER, is_bot: true } }),
    );
    rig.tg.pressData(`rm:${thread}`, [...rig.tg.messages.values()][0], STRANGER);
    await settle();
    assert.deepEqual(rig.sessions.said, []);
    assert.equal(rig.tg.calls.length, before);
    assert.equal(rig.service.view().droppedToday, 4);
    for (const file of fs.readdirSync(rig.userData)) assert.ok(!fs.readFileSync(path.join(rig.userData, file), 'utf8').includes('чужой секрет'));
  });

  it('повреждённый файл настроек: не исполняется ничего, причина в окне', async (t) => {
    const rig = await bound(t);
    rig.sessions.add(1);
    fs.writeFileSync(path.join(rig.userData, 'telegram.json'), '{"version":1,"owner":');
    rig.tg.push(rig.tg.message('/sessions'));
    await settle();
    assert.equal(rig.tg.all(), '');
    assert.match(rig.service.view().configProblem ?? '', /повреждён/);
  });
});

describe('владение ботом (FR-23003)', () => {
  it('токен и привязка общие: в другом воркспейсе бота только включают', async (t) => {
    const rig = await bound(t);
    const other = rig.second(9);
    other.start();
    const { bot, owner, code, enabled } = other.view();
    assert.deepEqual([bot, owner, code, enabled], [rig.service.view().bot, rig.service.view().owner, null, false]);
    rig.service.close();
    other.setEnabled(true);
    await settle();
    assert.equal(stateText(other.view().state), 'работает');
  });

  it('держит включивший первым, второй называет воркспейс и берёт бота после его закрытия', async (t) => {
    const rig = await bound(t);
    const other = rig.second(9);
    other.start();
    other.setEnabled(true);
    assert.equal(stateText(other.view().state), 'занят другим окном Cyborg: main');
    other.refresh();
    assert.equal(other.view().state.kind, 'busy-window');
    rig.service.close();
    other.refresh();
    await settle();
    assert.equal(stateText(other.view().state), 'работает');
  });

  it('аварийно завершённый владелец бота не держит', async (t) => {
    const rig = telegramRig(t);
    fs.writeFileSync(path.join(rig.userData, 'telegram-bot.lock'), '777');
    rig.service.start();
    await rig.service.setToken(TOKEN);
    await settle();
    assert.equal(rig.service.view().state.kind, 'unbound');
  });

  it('замок, переживший перезагрузку, не держит бота, хотя номер процесса снова занят', async (t) => {
    const rig = telegramRig(t);
    const lock = path.join(rig.userData, 'telegram-bot.lock');
    rig.second(777);
    fs.writeFileSync(lock, '777');
    rig.service.start();
    await rig.service.setToken(TOKEN);
    assert.equal(rig.service.view().state.kind, 'busy-window');
    rig.ports.bootedAt = () => Date.now() + 1000;
    rig.service.refresh();
    await settle();
    assert.equal(rig.service.view().state.kind, 'unbound');
  });

  it('тема сессии другого окна не закрывается, текст в ней не уходит', async (t) => {
    const rig = await bound(t);
    rig.sessions.add(1);
    rig.event('session:waiting', { id: 1, reason: 'Ход завершён, ждёт ответа' });
    await settle();
    const thread = rig.tg.threadOf('CC1');
    const other = rig.second(9);
    other.start();
    other.setEnabled(true);
    rig.service.setEnabled(false);
    rig.sessions.list.clear();
    other.refresh();
    await settle();
    assert.doesNotMatch(rig.tg.topics.get(thread) ?? '', /✓/);
    rig.tg.push(rig.tg.message('привет', { thread }));
    await settle();
    assert.match(rig.tg.all(), /сессия в другом окне Cyborg/);
    assert.deepEqual(rig.sessions.said, []);
  });
});

describe('сбои Telegram (NFR-23004)', () => {
  it('409 - занят другой программой, 401 - бот выключен до нового токена', async (t) => {
    const rig = await bound(t);
    rig.tg.intercept = (method) => {
      if (method === 'getUpdates') throw new TelegramError(409, 'Conflict');
    };
    rig.tg.push(rig.tg.message('/help'));
    await settle();
    assert.equal(stateText(rig.service.view().state), 'занят другой программой');
    rig.tg.intercept = () => {
      throw new TelegramError(401, 'Unauthorized');
    };
    rig.service.setEnabled(false);
    rig.service.setEnabled(true);
    await settle();
    assert.match(stateText(rig.service.view().state), /токен отозван/);
    rig.tg.intercept = () => undefined;
    await rig.service.setToken(TOKEN);
    await settle();
    assert.equal(stateText(rig.service.view().state), 'работает');
  });

  it('403 - бот заблокирован, сообщения не копятся; сообщение человека возвращает работу', async (t) => {
    const rig = await bound(t);
    rig.sessions.add(1);
    rig.tg.intercept = (method) => {
      if (method === 'createForumTopic') throw new TelegramError(403, 'Forbidden: bot was blocked by the user');
    };
    rig.event('session:waiting', { id: 1, reason: 'Ход завершён, ждёт ответа' });
    await settle();
    assert.equal(stateText(rig.service.view().state), 'бот заблокирован в Telegram');
    rig.tg.intercept = () => undefined;
    rig.event('session:waiting', { id: 1, reason: 'Ход завершён, ждёт ответа' });
    await settle();
    assert.equal(rig.tg.topics.size, 0);
    rig.tg.push(rig.tg.message('/help'));
    await settle();
    assert.equal(stateText(rig.service.view().state), 'работает');
    assert.match(rig.tg.all(), /\/sessions/);
  });

  it('обрыв: одно последнее сообщение на сессию, после связи уходит оно', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const rig = await bound(t);
    let down = true;
    rig.tg.intercept = (method) => {
      if (down && method !== 'getUpdates') throw new TelegramError(0, 'нет связи с Telegram');
    };
    rig.sessions.add(1, { lastAnswer: 'первый' });
    rig.sessions.add(2, { lastAnswer: 'соседний' });
    rig.event('session:waiting', { id: 1, reason: 'Ход завершён, ждёт ответа' });
    await settle();
    assert.match(stateText(rig.service.view().state), /^нет связи/);
    rig.event('session:waiting', { id: 2, reason: 'Ход завершён, ждёт ответа' });
    for (const text of ['второй', 'третий']) {
      rig.sessions.set(1, { lastAnswer: text });
      rig.event('session:waiting', { id: 1, reason: 'Ход завершён, ждёт ответа' });
    }
    down = false;
    t.mock.timers.tick(60_000);
    await settle();
    assert.equal([...rig.tg.messages.values()].length, 2);
    assert.match(rig.tg.all(), /третий/);
    assert.doesNotMatch(rig.tg.all(), /первый|второй/);
    assert.equal(stateText(rig.service.view().state), 'работает');
  });

  it('повтор того же обновления второй раз не исполняется', async (t) => {
    const rig = await bound(t);
    rig.sessions.add(1);
    rig.event('session:waiting', { id: 1, reason: 'Ход завершён, ждёт ответа' });
    await settle();
    const update = rig.tg.message('один раз', { thread: rig.tg.threadOf('CC1') });
    rig.tg.push(update);
    await settle();
    (rig.tg as unknown as { nextUpdate: number }).nextUpdate--;
    rig.tg.push(update);
    await settle();
    assert.equal(rig.sessions.said.length, 1);
  });
});
