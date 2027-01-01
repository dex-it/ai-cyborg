import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it, type TestContext } from 'node:test';
import { askHook } from '../src/agentd/ask-hook';
import { AskDesk, isDecisive, type Ask, type AskDeps, type AskEnd } from '../src/main/asks';
import { McpServer } from '../src/main/mcp';
import { settle } from './telegram-rig';

const bash = (command: string, extra: object = {}) => ({ tool_name: 'Bash', tool_input: { command }, cwd: '/w', ...extra });

function desk(deps: Partial<AskDeps> = {}) {
  const log: { opened: Ask[]; closed: AskEnd[]; labels: string[]; answered: number[] } = { opened: [], closed: [], labels: [], answered: [] };
  const asks = new AskDesk({ sync: () => undefined, answered: (id) => void log.answered.push(id), confirmMs: 10, ...deps });
  asks.listen({ open: (ask) => !!log.opened.push(ask), closed: (_ask, end) => void log.closed.push(end), windowOnly: (_id, label) => void log.labels.push(label) });
  return { asks, log };
}
const signal = (): AbortSignal => new AbortController().signal;

describe('ожидание решения', () => {
  it('некому отвечать или запрос не разобрать - решения нет', async () => {
    const { asks } = desk();
    for (const body of [null, {}, { tool_name: 'Bash' }, { tool_name: 1, tool_input: {} }]) assert.equal(await asks.hold(1, body, signal()), null);
    asks.listen(null);
    assert.equal(await asks.hold(1, bash('ls'), signal()), null);
  });

  it('срок истёк - хук отпущен, запрос остаётся терминалу', async () => {
    const { asks, log } = desk({ holdMs: 5 });
    const held = asks.hold(1, bash('ls'), signal());
    await new Promise((resolve) => setTimeout(resolve, 30));
    assert.equal(await held, null);
    assert.deepEqual(log.closed, ['released']);
  });

  it('ответ после закрытия - поздний; хук умер до доставки - тоже', async () => {
    const { asks, log } = desk();
    const controller = new AbortController();
    void asks.hold(1, bash('ls'), controller.signal);
    controller.abort();
    assert.equal(await asks.answer(log.opened[0].id, { kind: 'allow' }), 'late');
    const held = asks.hold(1, bash('pwd'), signal());
    const result = asks.answer(log.opened[1].id, { kind: 'allow' });
    (await held)?.delivered(false);
    assert.equal(await result, 'late');
    assert.deepEqual(log.answered, []);
  });

  it('ответ на вопрос без подтверждения сессии - «не подтверждено»', async () => {
    const { asks, log } = desk();
    const held = asks.hold(1, { tool_name: 'AskUserQuestion', tool_input: { questions: [{ question: 'q' }] } }, signal());
    const result = asks.answer(log.opened[0].id, { kind: 'answers', answers: { q: 'a' } });
    (await held)?.delivered(true);
    assert.equal(await result, 'unconfirmed');
  });

  it('тот же вызов узнаётся по аргументам в любом порядке, чужой - нет; конец хода закрывает остальное', async () => {
    const { asks, log } = desk();
    void asks.hold(1, { tool_name: 'X', tool_input: { a: 1, b: { c: 2, d: 3 } } }, signal());
    void asks.hold(1, bash('ls'), signal());
    void asks.hold(2, bash('ls'), signal());
    asks.event(1, { hook_event_name: 'PostToolUse', tool_name: 'X', tool_input: { a: 1, b: { c: 2, d: 4 } } });
    assert.deepEqual(log.closed, []);
    asks.event(1, { hook_event_name: 'PostToolUse', tool_name: 'X', tool_input: { b: { d: 3, c: 2 }, a: 1 } });
    assert.deepEqual(log.closed, ['terminal']);
    asks.event(1, { hook_event_name: 'Stop' });
    assert.deepEqual(log.closed, ['terminal', 'terminal']);
    asks.drop(2);
    assert.deepEqual(log.closed, ['terminal', 'terminal', 'gone']);
  });

  it('сессия снова работает, только когда решены все её запросы', async () => {
    const { asks, log } = desk();
    const first = asks.hold(1, bash('a'), signal());
    const second = asks.hold(1, bash('b'), signal());
    void asks.answer(log.opened[0].id, { kind: 'allow' });
    (await first)?.delivered(true);
    assert.deepEqual(log.answered, []);
    void asks.answer(log.opened[1].id, { kind: 'deny' });
    (await second)?.delivered(true);
    assert.deepEqual(log.answered, [1]);
  });
});

describe('субагенты', () => {
  const agent = (name: string, id: string, extra: object = {}) => ({ hook_event_name: name, tool_name: 'Agent', tool_use_id: id, ...extra });

  it('обычный держится, ушедший в фон отпускается, вложенный в фоновый не держится', async () => {
    const { asks, log } = desk();
    asks.event(1, agent('PreToolUse', 't1'));
    const held = asks.hold(1, bash('ls', { agent_id: 'a' }), signal());
    assert.equal(log.opened.length, 1);
    asks.event(1, agent('PostToolUse', 't1', { tool_response: { status: 'async_launched', agentId: 'a' } }));
    assert.equal(await held, null);
    assert.deepEqual(log.closed, ['released']);
    asks.event(1, agent('PreToolUse', 't2', { agent_id: 'a' }));
    assert.equal(await asks.hold(1, bash('ls', { agent_id: 'b' }), signal()), null);
    assert.deepEqual(log.labels, ['Фоновый агент просит разрешение']);
  });

  it('вызова агента не видно либо запущен Workflow - агент считается фоновым', async () => {
    const { asks, log } = desk();
    assert.equal(await asks.hold(1, bash('ls', { agent_id: 'x' }), signal()), null);
    asks.event(1, { hook_event_name: 'PreToolUse', tool_name: 'Workflow', tool_use_id: 'w' });
    asks.event(1, agent('PreToolUse', 't1'));
    assert.equal(await asks.hold(1, bash('ls', { agent_id: 'y' }), signal()), null);
    assert.equal(log.labels.length, 2);
  });
});

it('решает нажатие клавиши или мыши, а не движение и ответы терминала', () => {
  for (const data of ['\r', '1', 'y', '\x1b', '\x03', '\x1b[<0;10;5M']) assert.equal(isDecisive(data), true, JSON.stringify(data));
  for (const data of ['\x1b[A', '\x1b[B', '\x1bOA', '\x1b[I', '\x1b[O', '\x1b[<35;1;2M', '\x1b[<64;1;2M', '\x1b[?62;22c', '\x1b]11;rgb:0/0/0\x07']) assert.equal(isDecisive(data), false, JSON.stringify(data));
});

describe('хук и сервер', () => {
  async function server(t: TestContext) {
    const flag = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'cyborg-ask-')), 'ask');
    const { asks, log } = desk({ flag, confirmMs: 1000 });
    const mcp = new McpServer({ tools: () => [], call: async () => '' }, 'v', undefined, asks);
    await mcp.listen();
    const config = path.join(path.dirname(flag), 'mcp.json');
    fs.writeFileSync(config, JSON.stringify(mcp.connect(7)));
    t.after(() => {
      mcp.close();
      fs.rmSync(path.dirname(flag), { recursive: true, force: true });
    });
    return { asks, log, config, flag, mcp };
  }
  const opened = async (log: { opened: Ask[] }): Promise<Ask> => {
    for (let i = 0; i < 200 && !log.opened.length; i++) await new Promise((resolve) => setTimeout(resolve, 5));
    return log.opened[0];
  };

  it('решение доходит до хука сессии, чей токен', async (t) => {
    const { asks, log, config } = await server(t);
    const output = askHook(JSON.stringify(bash('ls')), config);
    const ask = await opened(log);
    assert.equal(ask.session, 7);
    assert.equal(await asks.answer(ask.id, { kind: 'deny' }), 'accepted');
    assert.equal(JSON.parse((await output) ?? '').hookSpecificOutput.decision.behavior, 'deny');
  });

  it('ответ на вопрос принят, когда сессия его подтвердила, а соединение хука уже закрыто', async (t) => {
    const { asks, log, config } = await server(t);
    const call = { tool_name: 'AskUserQuestion', tool_input: { questions: [{ question: 'q' }] } };
    const output = askHook(JSON.stringify(call), config);
    const result = asks.answer((await opened(log)).id, { kind: 'answers', answers: { q: 'a' } });
    await output;
    await new Promise((resolve) => setTimeout(resolve, 20));
    asks.event(7, { hook_event_name: 'PostToolUse', ...call });
    assert.equal(await result, 'accepted');
  });

  it('отпущенный хук, чужой токен и недоступный сервер - решения нет', async (t) => {
    const { asks, log, config, mcp } = await server(t);
    const output = askHook(JSON.stringify(bash('ls')), config);
    await opened(log);
    asks.listen(null);
    assert.equal(await output, null);
    mcp.disconnect(7);
    assert.equal(await askHook(JSON.stringify(bash('ls')), config), null);
    assert.equal(await askHook('{}', '/нет/файла'), null);
  });

  it('признак для хука есть, только пока отвечать есть кому', async (t) => {
    const { asks, flag } = await server(t);
    assert.equal(fs.existsSync(flag), true);
    asks.listen(null);
    await settle(1);
    assert.equal(fs.existsSync(flag), false);
  });
});
