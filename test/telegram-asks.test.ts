import assert from 'node:assert/strict';
import { describe, it, type TestContext } from 'node:test';
import { visible } from '../src/main/clean-text';
import { essenceOf } from '../src/main/telegram/ask-text';
import type { Ask } from '../src/main/asks';
import { TelegramError } from '../src/main/telegram/api';
import { bound, settle, type Rig } from './telegram-rig';

const COLOR = { question: 'Какой цвет?', header: 'Цвет', multiSelect: false, options: [{ label: 'Красный', description: 'тёплый' }, { label: 'Синий', description: 'холодный' }] };
const SIZES = { question: 'Какие размеры?', header: 'Размер', multiSelect: true, options: [{ label: 'S', description: '' }, { label: 'M', description: '' }, { label: 'L', description: '' }] };
const question = (...questions: object[]) => ({ tool_name: 'AskUserQuestion', tool_input: { questions } });
const bash = (command: string, extra: object = {}) => ({ tool_name: 'Bash', tool_input: { command }, ...extra });
const decision = (hook: { output?: any }) => hook.output?.hookSpecificOutput.decision;

async function asking(t: TestContext, options?: Parameters<typeof bound>[1]): Promise<Rig> {
  const rig = await bound(t, options);
  rig.sessions.add(1, { state: 'asking', reason: 'Просит разрешение' });
  return rig;
}

const pressed = async (rig: Rig, label: string): Promise<void> => {
  rig.tg.press(label);
  await settle();
};

describe('вопрос с вариантами (FR-23007)', () => {
  it('нажатие отвечает сессии исходными вопросами и ответом; сообщение показывает исход', async (t) => {
    const rig = await asking(t);
    const hook = rig.hook(1, question(COLOR));
    await settle();
    assert.match(rig.tg.all(), /Какой цвет\?[\s\S]*1\. Красный - тёплый/);
    assert.deepEqual(rig.tg.labels(), ['Красный', 'Синий']);
    await pressed(rig, 'Синий');
    assert.deepEqual(decision(hook), { behavior: 'allow', updatedInput: { questions: [COLOR], answers: { 'Какой цвет?': 'Синий' } } });
    assert.match(rig.tg.all(), /^<b>Отвечено: Синий/);
    assert.deepEqual(rig.tg.labels(), []);
    assert.equal(rig.sessions.info(1)?.state, 'working');
  });

  it('несколько вопросов идут по одному и уходят вместе; несколько вариантов - «Готово»', async (t) => {
    const rig = await asking(t);
    const hook = rig.hook(1, question(COLOR, SIZES));
    await settle();
    assert.match(rig.tg.all(), /Вопрос 1 из 2/);
    assert.doesNotMatch(rig.tg.all(), /размеры/);
    await pressed(rig, 'Красный');
    assert.equal(hook.done, false);
    assert.match(rig.tg.all(), /Ответ: Красный[\s\S]*Вопрос 2 из 2/);
    await pressed(rig, 'Готово');
    assert.equal(rig.tg.answers.at(-1), 'Отметь хотя бы один вариант');
    await pressed(rig, '☐ L');
    await pressed(rig, '☐ M');
    await pressed(rig, '☐ S');
    await pressed(rig, '☑ M');
    await pressed(rig, 'Готово');
    assert.deepEqual(decision(hook).updatedInput.answers, { 'Какой цвет?': 'Красный', 'Какие размеры?': 'S, L' });
  });

  it('текст в теме - свой ответ, вместе с отмеченными; в сессию сообщением не уходит', async (t) => {
    const rig = await asking(t);
    const hook = rig.hook(1, question(SIZES));
    await settle();
    await pressed(rig, '☐ L');
    rig.tg.push(rig.tg.message('XXL', { thread: rig.tg.threadOf('CC1') }));
    await settle();
    assert.deepEqual(decision(hook).updatedInput.answers, { 'Какие размеры?': 'L, XXL' });
    assert.deepEqual(rig.sessions.said, []);
    assert.match(rig.tg.all(), /Отвечено<\/b>$/);
  });

  it('текст, написанный до закрытия вопроса, переспрашивается; написанный до вопроса ответом не считается', async (t) => {
    const rig = await asking(t);
    let now = 1_000_000_000_000;
    rig.tg.clock = () => now;
    const early = rig.tg.message('раньше вопроса', { thread: 0 });
    now += 10_000;
    const hook = rig.hook(1, question(COLOR));
    await settle();
    const thread = rig.tg.threadOf('CC1');
    early.message!.message_thread_id = thread;
    rig.sessions.reply = { kind: 'failed', reason: 'сессия ждёт человека' };
    rig.tg.push(early);
    await settle();
    assert.equal(hook.done, false);
    assert.equal(rig.sessions.said.length, 1);
    now += 5000;
    const late = rig.tg.message('зелёный', { thread });
    now += 5000;
    hook.abort();
    await settle();
    rig.tg.push(late);
    await settle();
    assert.equal(rig.sessions.said.length, 1);
    assert.match(rig.tg.all(), /Вопрос уже закрыт/);
    rig.sessions.reply = { kind: 'sent' };
    await pressed(rig, 'Отправить');
    assert.equal(rig.sessions.said.at(-1)?.text, 'зелёный');
  });

  it('ответили в терминале: «Отвечено в Cyborg», кнопка ничего не делает', async (t) => {
    const rig = await asking(t);
    const hook = rig.hook(1, question(COLOR));
    await settle();
    const message = [...rig.tg.messages.values()][0];
    const data = message.rows[0][0].callback_data ?? '';
    rig.asks.event(1, { hook_event_name: 'PostToolUse', tool_name: 'AskUserQuestion', tool_input: { questions: [COLOR], answers: { 'Какой цвет?': 'Синий' } } });
    await settle();
    assert.equal(hook.done, true);
    assert.equal(hook.output, undefined);
    assert.match(rig.tg.all(), /Отвечено в Cyborg/);
    rig.tg.pressData(data, message);
    await settle();
    assert.equal(rig.tg.answers.at(-1), 'Уже неактуально');
  });

  it('человек за компьютером: сообщение приходит, когда он ушёл, а вопрос ещё открыт', async (t) => {
    t.mock.timers.enable({ apis: ['setInterval'] });
    const rig = await asking(t, { away: false });
    const first = rig.hook(1, question(COLOR));
    rig.hook(1, question(SIZES));
    await settle();
    first.abort();
    await settle();
    assert.equal(rig.tg.all(), '');
    rig.ports.awayNow = true;
    t.mock.timers.tick(5000);
    await settle();
    assert.match(rig.tg.all(), /размеры/);
    assert.doesNotMatch(rig.tg.all(), /цвет/);
  });

  it('бот выключен при открытом вопросе: хук отпущен без решения, сообщение зовёт в окно', async (t) => {
    const rig = await asking(t);
    const hook = rig.hook(1, question(COLOR));
    await settle();
    rig.service.setEnabled(false);
    await settle();
    assert.equal(hook.done, true);
    assert.equal(hook.output, undefined);
    assert.equal(rig.tg.all(), '<b>Ответь в окне Cyborg</b>');
    assert.deepEqual(rig.tg.labels(), []);
    const later = rig.hook(1, question(COLOR));
    await settle();
    assert.equal(later.done, true);
  });

  it('аварийный конец: после запуска кнопки прежних вопросов сняты', async (t) => {
    const rig = await asking(t);
    rig.hook(1, question(COLOR));
    await settle();
    rig.tg.intercept = (method) => {
      if (method === 'editMessageText') throw new Error('процесс умер');
    };
    rig.service.close();
    await settle();
    rig.tg.intercept = () => undefined;
    assert.equal(rig.tg.labels().length, 2);
    rig.restart();
    await settle();
    assert.deepEqual(rig.tg.labels(), ['Удалить тему']);
  });

  it('вопрос не показать (незнакомый состав, «Только причина») - только причина и «ответь в окне»', async (t) => {
    const rig = await asking(t);
    assert.equal(rig.hook(1, { tool_name: 'AskUserQuestion', tool_input: { questions: [{ question: 'x' }] } }).done, false);
    await settle();
    rig.service.setSettings({ content: 'reason', when: 'always' });
    const hook = rig.hook(1, question(COLOR));
    rig.event('session:waiting', { id: 1, reason: 'Задаёт вопрос' });
    await settle();
    assert.equal(hook.done, true);
    assert.equal(rig.tg.all(), '<b>Задаёт вопрос: ответь в окне Cyborg</b>');
  });

  it('вид сменили на «Только причина», пока вопрос ждал ухода человека: содержимое не уходит', async (t) => {
    t.mock.timers.enable({ apis: ['setInterval'] });
    const rig = await asking(t, { away: false });
    const hook = rig.hook(1, question(COLOR));
    rig.service.setSettings({ content: 'reason', when: 'away' });
    rig.ports.awayNow = true;
    t.mock.timers.tick(5000);
    await settle();
    assert.equal(hook.done, true);
    assert.equal(rig.tg.all(), '<b>Задаёт вопрос: ответь в окне Cyborg</b>');
  });
});

describe('разрешение (FR-23008)', () => {
  it('суть и кнопки; «Разрешить» и «Отклонить» доходят до сессии, второе сообщение об ожидании не приходит', async (t) => {
    const rig = await asking(t);
    const yes = rig.hook(1, bash('npm test', { tool_input: { command: 'npm test', dangerouslyDisableSandbox: true } }));
    rig.event('session:waiting', { id: 1, reason: 'Просит разрешение' });
    await settle();
    assert.equal(rig.tg.messages.size, 1);
    assert.match(rig.tg.all(), /Просит разрешение: Bash[\s\S]*npm test[\s\S]*\/repo\/api[\s\S]*dangerouslyDisableSandbox/);
    await pressed(rig, 'Разрешить');
    assert.deepEqual(decision(yes), { behavior: 'allow' });
    assert.match(rig.tg.all(), /^<b>Разрешено/);
    const no = rig.hook(1, bash('rm -rf x'));
    await settle();
    await pressed(rig, 'Отклонить');
    assert.equal(decision(no).behavior, 'deny');
    assert.match(rig.tg.all(), /Отклонено/);
  });

  it('длинная команда: «Разрешить» только после показа целиком', async (t) => {
    const rig = await asking(t);
    const hook = rig.hook(1, bash(`echo ${'а '.repeat(1200)}; rm -rf /важное`));
    await settle();
    assert.deepEqual(rig.tg.labels(), ['Показать полностью', 'Отклонить']);
    assert.match(rig.tg.all(), /Показано не всё/);
    assert.doesNotMatch(rig.tg.all(), /важное/);
    await pressed(rig, 'Показать полностью');
    assert.match(rig.tg.all(), /важное/);
    await pressed(rig, 'Разрешить');
    assert.equal(decision(hook).behavior, 'allow');
    assert.deepEqual(rig.tg.labels(), []);
    assert.equal(rig.tg.all().match(/Разрешено/g)?.length, 2);
  });

  it('целиком показать не вышло - «Разрешить» не появляется', async (t) => {
    const rig = await asking(t);
    rig.hook(1, bash('x'.repeat(50_000)));
    await settle();
    rig.tg.intercept = (method) => {
      if (method === 'sendDocument') throw new Error('нет');
    };
    await pressed(rig, 'Показать полностью');
    assert.equal(rig.tg.answers.at(-1), 'Целиком не показать: реши в окне Cyborg');
    assert.deepEqual(rig.tg.labels(), ['Показать полностью', 'Отклонить']);
  });

  it('много мелких правок: показано не всё, и «Разрешить» нет', async (t) => {
    const rig = await asking(t);
    const edits = [...Array.from({ length: 400 }, (_, i) => ({ old_string: `a${i}`, new_string: 'b' })), { old_string: 'x', new_string: 'опасное' }];
    rig.hook(1, { tool_name: 'MultiEdit', tool_input: { file_path: '/a', edits } });
    await settle();
    assert.deepEqual(rig.tg.labels(), ['Показать полностью', 'Отклонить']);
    assert.ok(rig.tg.all().length < 4096);
  });

  it('разметка не принята, а простой текст длиннее предела: урезанным запрос не показан', async (t) => {
    const rig = await asking(t);
    rig.hook(1, bash('ы'.repeat(20_000)));
    await settle();
    rig.tg.intercept = (method, params) => {
      if (method === 'sendMessage' && params.parse_mode) throw new TelegramError(400, "Bad Request: can't parse entities");
    };
    await pressed(rig, 'Показать полностью');
    assert.ok([...rig.tg.messages.values()].every((m) => m.text.length <= 4096));
  });

  it('«Только причина» включили, пока сообщение ждало связи: содержимое не уходит', async (t) => {
    const rig = await asking(t);
    let down = true;
    rig.tg.intercept = (method) => {
      if (down && method === 'sendMessage') throw new TelegramError(0, 'нет связи');
    };
    const hook = rig.hook(1, bash('секретная команда'));
    await settle();
    rig.service.setSettings({ content: 'reason', when: 'always' });
    down = false;
    await new Promise((resolve) => setTimeout(resolve, 1200));
    await settle();
    assert.equal(hook.done, true);
    assert.doesNotMatch(rig.tg.all(), /секретная/);
    assert.match(rig.tg.all(), /ответь в окне Cyborg/);
  });

  it('два запроса сразу - два сообщения, решение уходит своему', async (t) => {
    const rig = await asking(t);
    const a = rig.hook(1, bash('первая'));
    const b = rig.hook(1, bash('вторая'));
    await settle();
    assert.equal(rig.tg.messages.size, 2);
    await pressed(rig, 'Отклонить');
    assert.equal(a.done, false);
    assert.equal(decision(b).behavior, 'deny');
    await pressed(rig, 'Разрешить');
    assert.equal(decision(a).behavior, 'allow');
  });

  it('фоновый агент и план: без кнопок, хук не держится, причина названа', async (t) => {
    const rig = await asking(t);
    rig.asks.event(1, { hook_event_name: 'PreToolUse', tool_name: 'Agent', tool_use_id: 't1' });
    rig.asks.event(1, { hook_event_name: 'PostToolUse', tool_name: 'Agent', tool_use_id: 't1', tool_response: { status: 'async_launched', agentId: 'bg' } });
    const hook = rig.hook(1, bash('ls', { agent_id: 'bg' }));
    rig.event('session:waiting', { id: 1, reason: 'Просит разрешение' });
    await settle();
    assert.equal(hook.done, true);
    assert.equal(rig.tg.all(), '<b>Фоновый агент просит разрешение: ответь в окне Cyborg</b>');
    assert.deepEqual(rig.tg.labels(), []);
    rig.hook(1, { tool_name: 'ExitPlanMode', tool_input: { plan: 'секретный план' } });
    rig.event('session:waiting', { id: 1, reason: 'Просит разрешение' });
    await settle();
    assert.match(rig.tg.all(), /План ждёт одобрения: ответь в окне Cyborg/);
    assert.doesNotMatch(rig.tg.all(), /секретный/);
  });

  it('человек нажал клавишу в терминале: запрос отдан окну', async (t) => {
    const rig = await asking(t);
    const hook = rig.hook(1, bash('npm test'));
    await settle();
    rig.asks.keys(1, '\x1b[B');
    assert.equal(hook.done, false);
    rig.asks.keys(1, '\r');
    await settle();
    assert.equal(hook.done, true);
    assert.match(rig.tg.all(), /Решается в окне Cyborg/);
    assert.deepEqual(rig.tg.labels(), []);
  });
});

describe('суть запроса', () => {
  const of = (tool: string, input: Record<string, unknown>): Ask => ({ id: '1', session: 1, tool, input, cwd: '/w', agent: '' });

  it('правка файла - изменение, запись - содержимое, остальные аргументы - перечнем', () => {
    const edit = essenceOf(of('Edit', { file_path: '/a.ts', old_string: 'x\ny', new_string: 'z', replace_all: true })).text;
    assert.match(edit, /\/a\.ts[\s\S]*```diff\n- x\n- y\n\+ z\n```[\s\S]*"replace_all": true/);
    assert.match(essenceOf(of('Write', { file_path: '/a', content: 'тело' })).text, /Содержимое файла:\n```\nтело/);
    assert.match(essenceOf(of('MultiEdit', { file_path: '/a', edits: [{ old_string: 'a', new_string: 'b' }] })).text, /- a\n\+ b/);
    assert.match(essenceOf(of('WebFetch', { url: 'https://x', prompt: 'суть' })).text, /Адрес:\n```\nhttps:\/\/x[\s\S]*"prompt": "суть"/);
  });

  it('инструмент MCP: сервер и аргументы', () => {
    assert.match(essenceOf(of('mcp__github__create_issue', { title: 'т' })).text, /Сервер:\n```\ngithub[\s\S]*"title": "т"/);
  });

  it('обратные кавычки команды не закрывают блок, невидимые знаки видны', () => {
    const { text } = essenceOf(of('Bash', { command: 'echo a\n```\nrm -rf /\u202e\u200b' }));
    assert.match(text, /````sh\necho a\n```\nrm -rf \/\\u\{202e\}\\u\{200b\}\n````/);
    assert.equal(visible('a\tb\nc 👍'), 'a\tb\nc 👍');
  });

  it('длинный ряд обратных апострофов не раздувает ограду', () => {
    const { text, cut } = essenceOf(of('Bash', { command: `echo ${'`'.repeat(1400)}` }), 1500);
    assert.ok(text.length < 200);
    assert.match(text, /echo \\u\{60\}×1400/);
    assert.equal(cut, false);
  });

  it('обрезка отмечена, даже если не вошёл только каталог', () => {
    assert.equal(essenceOf(of('Bash', { command: 'x'.repeat(1499) }), 1500).cut, true);
    assert.equal(essenceOf(of('Bash', { command: 'x' }), 1500).cut, false);
  });
});
