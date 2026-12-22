import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { actionTerminalLaunch, launchFileWriter, macLaunchText } from '../src/main/action-terminal';
import { removeOwnEnvFiles } from '../src/main/run-file';
import { MAC_SCRIPT, noTerminalMessage, terminalLaunch, type TerminalLaunch } from '../src/main/run-terminal';
import { shQuote } from '../src/shared/shell-quote';

let base: string;
let home: string;
let envDir: string;
beforeEach(() => {
  base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cyborg-aterm-')));
  home = path.join(base, 'home');
  envDir = path.join(base, 'run-env');
  fs.mkdirSync(home);
});
afterEach(() => fs.rmSync(base, { recursive: true, force: true }));

const childEnv = (): NodeJS.ProcessEnv => ({ PATH: '/usr/bin:/bin', HOME: home, SHELL: '/bin/sh' });
const action = (script: string, ...values: string[]): string[] => ['/bin/sh', '-lc', script, 'cyborg-action', ...values];
const noWrite = (): string => assert.fail('файл запуска пишется только на macOS');

function mkdir(name: string): string {
  const dir = path.join(base, name);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

/** Эмулятор kitty принимает argv поэлементно: тест исполняет его так же, отвечая Enter на ожидание. */
function runLinux(r: TerminalLaunch): string {
  assert.ok('args' in r, JSON.stringify(r));
  const out = spawnSync(r.args[0], r.args.slice(1), { input: '\n', env: childEnv(), encoding: 'utf8', cwd: base });
  return out.stdout + out.stderr;
}

/** Terminal.app исполняет «exec» и quoted form of каждого аргумента osascript в логин-оболочке. */
function runMac(r: TerminalLaunch): string {
  assert.ok('args' in r, JSON.stringify(r));
  assert.equal(r.cmd, 'osascript');
  const head = MAC_SCRIPT.flatMap((line) => ['-e', line]);
  assert.deepEqual(r.args.slice(0, head.length), head);
  const command = ['exec', ...r.args.slice(head.length).map(shQuote)].join(' ');
  const out = spawnSync('/bin/sh', ['-c', command], { input: '\n', env: childEnv(), encoding: 'utf8', cwd: base });
  return out.stdout + out.stderr;
}

function fakeKitty(): (file: string) => boolean {
  return (file) => file === '/t/kitty';
}

function listAll(dir: string): string[] {
  return fs.readdirSync(dir, { recursive: true }).map(String);
}

describe('actionTerminalLaunch', () => {
  it('ST-22004 AC-1 linux: окно эмулятора открыто в корне дерева, после команды код выхода и ожидание Enter', () => {
    const root = mkdir('repo');
    const env = { ...childEnv(), PATH: '/t' };
    const r = actionTerminalLaunch('linux', env, root, action('pwd'), fakeKitty(), '', noWrite);
    assert.deepEqual(r, terminalLaunch('linux', env, root, action('pwd'), fakeKitty(), ''));
    assert.ok('cmd' in r && r.cmd === '/t/kitty');
    const out = runLinux(r);
    assert.match(out, new RegExp(`^${root}$`, 'm'));
    assert.match(out, /\[Код выхода 0\] Нажмите Enter, чтобы закрыть окно/);
    assert.match(runLinux(actionTerminalLaunch('linux', env, root, action('exit 3'), fakeKitty(), '', noWrite)), /\[Код выхода 3\] Нажмите Enter/);
  });

  it('ST-22004 AC-1 darwin, цель п.8: Terminal.app открыт в корне дерева, после команды код выхода и ожидание Enter', () => {
    const root = mkdir('repo');
    const r = actionTerminalLaunch('darwin', childEnv(), root, action('pwd'), undefined, '', launchFileWriter(envDir));
    assert.ok('args' in r);
    const launch = r.args.at(-1)!;
    assert.equal(path.dirname(path.dirname(launch)), envDir);
    assert.equal(fs.statSync(launch).mode & 0o777, 0o600);
    const out = runMac(r);
    assert.match(out, new RegExp(`^${root}$`, 'm'));
    assert.match(out, /\[Код выхода 0\] Нажмите Enter, чтобы закрыть окно/);
    assert.deepEqual(listAll(envDir), [], 'файл запуска и его каталог убраны после чтения');
    assert.match(runMac(actionTerminalLaunch('darwin', childEnv(), root, action('exit 4'), undefined, '', launchFileWriter(envDir))), /\[Код выхода 4\] Нажмите Enter/);
  });

  it('цель п.7.33: на macOS строка с обратной косой чертой, кавычкой и $(...) в имени запускается, значения доходят данными', () => {
    const root = mkdir("we\\ir'd $(touch X1); d");
    const file = path.join(root, "a\\b'$(touch X2);\\'c \\.ts");
    const r = actionTerminalLaunch('darwin', childEnv(), root, action('printf "<%s>\\n" "$1"; pwd', file), undefined, '', launchFileWriter(envDir));
    assert.ok('args' in r, JSON.stringify(r));
    assert.ok(r.args.every((a) => !a.includes('\\') && !a.includes('X2')), 'osascript получает только путь файла запуска');
    const out = runMac(r);
    assert.ok(out.includes(`<${file}>\n`), out);
    assert.match(out, /\[Код выхода 0\]/);
    assert.ok(out.split('\n').includes(root), out);
    assert.deepEqual(listAll(base).filter((n) => ['X1', 'X2'].includes(path.basename(n))), [], 'текст из имени не исполнен');
    // Прежний путь «Запустить в терминале» свой отказ сохраняет.
    const old = terminalLaunch('darwin', childEnv(), root, ['bash', file]);
    assert.ok('error' in old && /обратной косой чертой/.test(old.error));
  });

  it('цель п.8: файл окружения на macOS применён и удалён, как у «Запустить в терминале»', () => {
    const root = mkdir('repo');
    const envFile = path.join(mkdir('run-env-x/1-a'), 'env.sh');
    fs.writeFileSync(envFile, "export ENVT_MANAGED='да $x'\n", { mode: 0o600 });
    const out = runMac(actionTerminalLaunch('darwin', childEnv(), root, action('echo "[$ENVT_MANAGED]"'), undefined, envFile, launchFileWriter(envDir)));
    assert.match(out, /^\[да \$x\]$/m);
    assert.equal(fs.existsSync(envFile), false);
  });

  it('цель п.8: платформа - параметр; иная ОС - отказ, fish на macOS - отказ, без эмулятора на Linux - текст FR-18006; файл запуска только на macOS', () => {
    let writes = 0;
    const counting = (): string => (writes++, '/x/launch.sh');
    assert.deepEqual(actionTerminalLaunch('win32', childEnv(), '/d', action('pwd'), undefined, '', counting), { error: 'Запуск в терминале есть на macOS и Linux' });
    const fish = actionTerminalLaunch('darwin', { SHELL: '/usr/bin/fish' }, '/d', action('pwd'), undefined, '', counting);
    assert.ok('error' in fish && fish.error.includes('Логин-оболочка fish '));
    const none = { PATH: '/nowhere', SHELL: '/bin/sh' };
    assert.deepEqual(actionTerminalLaunch('linux', none, '/d', action('pwd'), () => false, '', counting), { error: noTerminalMessage(none) });
    assert.equal(writes, 0);
    const mac = actionTerminalLaunch('darwin', { SHELL: '/bin/zsh' }, '/d', action('pwd'), () => false, '', counting);
    assert.deepEqual(mac, { cmd: 'osascript', args: [...MAC_SCRIPT.flatMap((l) => ['-e', l]), '/bin/sh', '/x/launch.sh'] });
    assert.equal(writes, 1);
  });

  it('цель п.8: файл запуска - 0600 в каталоге 0700 с номером процесса; уборка файлов окружения его убирает', () => {
    const file = launchFileWriter(envDir)(macLaunchText('', '/d', action('pwd')));
    assert.equal(fs.statSync(file).mode & 0o777, 0o600);
    assert.equal(fs.statSync(path.dirname(file)).mode & 0o777, 0o700);
    assert.match(path.basename(path.dirname(file)), new RegExp(`^${process.pid}-`));
    removeOwnEnvFiles();
    assert.equal(fs.existsSync(path.dirname(file)), false);
  });
});
