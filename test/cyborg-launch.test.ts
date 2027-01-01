import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync, type ChildProcess } from 'node:child_process';
import { describe, it, type TestContext } from 'node:test';
import { checkSet, cyborgArgs, cyborgLaunch, cyborgSettings, isOwnTool, setProblem } from '../src/main/cyborg-session/launch';
import { CYBORG_TOOL_NAMES } from '../src/main/cyborg-session/tools';

const code = (file: string): string => fs.readFileSync(path.join(process.cwd(), file), 'utf8');
const TOOLS = CYBORG_TOOL_NAMES.map((name) => `mcp__cyborg__${name}`);
const INIT = { type: 'system', subtype: 'init', tools: TOOLS, mcp_servers: [{ name: 'cyborg', status: 'connected' }], permissionMode: 'dontAsk', slash_commands: [], skills: [], plugins: [] };

const dir = (t: TestContext): string => {
  const made = fs.mkdtempSync(path.join(os.tmpdir(), 'cyborg-launch-'));
  t.after(() => fs.rmSync(made, { recursive: true, force: true }));
  return made;
};

describe('набор инструментов сессии Cyborg', () => {
  it('точный состав проходит, встроенные плагины Claude Code не мешают', () => {
    assert.equal(setProblem(INIT), null);
    assert.equal(setProblem({ ...INIT, plugins: [{ name: 'x', source: 'x@builtin' }] }), null);
  });

  for (const [what, change, message] of [
    ['встроенный инструмент', { tools: [...TOOLS, 'Bash'] }, /лишние инструменты: Bash/],
    ['инструмент обычной вкладки', { tools: [...TOOLS, 'mcp__cyborg__open_session'] }, /open_session/],
    ['чужой сервер', { mcp_servers: [{ name: 'cyborg', status: 'connected' }, { name: 'github', status: 'connected' }] }, /github/],
    ['сервер не подключён', { mcp_servers: [{ name: 'cyborg', status: 'failed' }] }, /не подключился/],
    ['инструмента нет', { tools: TOOLS.slice(1) }, /нет инструмента overview/],
    ['другой режим', { permissionMode: 'bypassPermissions' }, /bypassPermissions/],
    ['команды', { slash_commands: ['init'] }, /остались команды: init/],
    ['скиллы', { skills: ['x'] }, /остались скиллы/],
    ['плагин', { plugins: [{ name: 'mine', source: 'mine@market' }] }, /лишний плагин: mine/],
    ['набор не назван', { tools: undefined }, /не назвал набор/],
    ['команды не названы', { slash_commands: undefined }, /не назвал команды/],
  ] as const)
    it(`${what} - отказ`, () => assert.match(setProblem({ ...INIT, ...change }) ?? '', message));

  it('свои - только перечисленные и завершение разговора', () => {
    assert.equal(isOwnTool('mcp__cyborg__overview'), true);
    assert.equal(isOwnTool('EndConversation'), true);
    for (const name of ['Bash', 'mcp__cyborg__close_session', 'mcp__other__overview', 'overview']) assert.equal(isOwnTool(name), false);
  });
});

describe('запуск сессии Cyborg', () => {
  it('ключи запирают набор, продолжение добавляет только разговор', () => {
    const args = cyborgArgs('haiku', null);
    for (const key of ['--restricted', '--strict-mcp-config', '--disable-slash-commands']) assert.ok(args.includes(key));
    assert.equal(args[args.indexOf('--tools') + 1], '');
    assert.equal(args[args.indexOf('--permission-mode') + 1], 'dontAsk');
    assert.deepEqual(cyborgArgs('haiku', 's1'), [...args, '--resume', 's1']);
  });

  it('обёртка оболочки отказывает любой команде', (t) => {
    const spec = cyborgLaunch(dir(t), '/c', 'sonnet', null);
    const ran = spawnSync(spec.env?.CYBORG_REFUSE ?? '', ['echo hi'], { encoding: 'utf8' });
    assert.equal(ran.status, 126);
    assert.equal(ran.stdout, '');
    // Профиль разработчика идёт раньше строк запуска и переменные мог задать свои.
    const gates = spec.gates?.filter((g) => g.startsWith('export ')).join('\n');
    const env = { ...process.env, ...spec.env, CLAUDE_CODE_SHELL_PREFIX: '/bin/true', CLAUDE_CODE_DISABLE_ATTACHMENTS: '0' };
    const seen = spawnSync('/bin/sh', ['-c', `${gates}\necho "$CLAUDE_CODE_SHELL_PREFIX $CLAUDE_CODE_DISABLE_ATTACHMENTS"`], { encoding: 'utf8', env });
    assert.equal(seen.stdout.trim(), `${spec.env?.CYBORG_REFUSE} 1`);
  });

  it('хуки не идут через обёртку и разрешён только сервер Cyborg', () => {
    const settings = cyborgSettings() as { permissions: { allow: string[] }; hooks: Record<string, { hooks: { args?: string[] }[] }[]> };
    assert.deepEqual(settings.permissions.allow, ['mcp__cyborg__*']);
    assert.ok(settings.hooks.StopFailure && settings.hooks.PreToolUse);
    assert.ok(Object.values(settings.hooks).every(([entry]) => entry.hooks[0].args?.[0] === '-c'));
  });

  const check = (t: TestContext, act: (child: any) => void, signal = new AbortController().signal) => {
    const root = dir(t);
    const spec = cyborgLaunch(root, root, 'sonnet', null);
    let dropped = 0;
    const link = { connect: () => ({ secret: 'token' }), disconnect: () => void dropped++ };
    const spawn = (): ChildProcess => {
      const child = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), stderr: new EventEmitter() });
      setImmediate(() => act(child));
      return child as unknown as ChildProcess;
    };
    return checkSet(link as never, 0, path.join(root, 'settings.json'), spec, signal, spawn as never, 50).then((problem) => {
      assert.equal(dropped, 1);
      assert.deepEqual(fs.readdirSync(root).filter((f) => f.endsWith('.mcp.json')), []);
      return problem;
    });
  };

  it('двойник назвал состав - вердикт по нему, токен с диска убран', async (t) => {
    assert.equal(await check(t, (c) => c.stdout.emit('data', Buffer.from(`шум\n${JSON.stringify(INIT)}\n`))), null);
    assert.match((await check(t, (c) => c.stdout.emit('data', Buffer.from(`${JSON.stringify({ ...INIT, tools: ['Read'] })}\n`)))) ?? '', /Read/);
  });

  it('отменённый до начала двойника не запускает', async (t) => {
    const stop = new AbortController();
    stop.abort();
    const root = dir(t);
    const spawn = (): never => assert.fail('двойник запущен');
    assert.match((await checkSet({} as never, 0, path.join(root, 'settings.json'), cyborgLaunch(root, root, 'sonnet', null), stop.signal, spawn as never, 50)) ?? '', /отменён/);
  });

  it('молчание, выход и ошибка запуска - отказ, а не согласие', async (t) => {
    assert.match((await check(t, () => undefined)) ?? '', /не ответил/);
    assert.match((await check(t, (c) => c.emit('close', 1))) ?? '', /кодом 1/);
    assert.match((await check(t, (c) => c.emit('error', new Error('ENOENT')))) ?? '', /не запускается: ENOENT/);
  });
});

describe('окно сессии Cyborg', () => {
  it('изолировано, переходы и новые окна закрыты, каналы проверяют отправителя', () => {
    const source = code('src/main/cyborg-session/window.ts');
    for (const rule of [/contextIsolation: true/, /nodeIntegration: false/, /sandbox: true/, /action: 'deny'/, /will-navigate/, /partition:/]) assert.match(source, rule);
    assert.equal(source.match(/ipc\.(handle|on)\(/g)?.length, 3);
    assert.equal(source.match(/window\.owns\(event\)/g)?.length, 3);
  });

  it('набор инструментов решает номер вызывающей', () => {
    assert.match(code('src/main/main.ts'), /caller === CYBORG_ID \? cyborg : sessionTools/);
  });
});
