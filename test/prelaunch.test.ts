import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { PRELAUNCH_GATE } from '../src/main/claude-args';
import { direnvCommand, PrelaunchStore } from '../src/main/prelaunch';

type T = { after: (fn: () => void) => void };
const tmp = (t: T): string => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cyborg-prelaunch-')));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};

describe('хранилище команд перед запуском Claude', () => {
  const store = (t: T) => new PrelaunchStore(path.join(tmp(t), 'session-prelaunch.json'));

  it('нет файла - команды нет; у каждого проекта своя, файл 0600', (t) => {
    const s = store(t);
    assert.equal(s.of('a'), '');
    s.set('a', '. ./a.env');
    s.set('b', 'nvm use');
    assert.deepEqual([s.of('a'), s.of('b'), s.of('c'), s.of('constructor')], ['. ./a.env', 'nvm use', '', '']);
    assert.equal(fs.statSync(s.file).mode & 0o777, 0o600);
  });

  it('пустая команда и команда из пробелов снимают запись', (t) => {
    const s = store(t);
    s.set('a', 'x');
    s.set('b', 'y');
    s.set('a', ' \n ');
    assert.deepEqual(JSON.parse(fs.readFileSync(s.file, 'utf8')), { b: 'y' });
  });

  it('не строка, NUL и больше 64 КиБ по байтам - отказ, прежняя команда цела', (t) => {
    const s = store(t);
    s.set('a', 'x');
    for (const bad of [5, null, undefined, {}, 'a\0b', 'я'.repeat(32 * 1024 + 1)]) assert.throws(() => s.set('a', bad));
    assert.equal(s.of('a'), 'x');
    s.set('a', 'я'.repeat(32 * 1024));
  });

  it('повреждённый файл - ошибка, а не «команды нет»; сохранение чинит его и оставляет копию', (t) => {
    for (const raw of ['{', '[]', '{"a":1}']) {
      const s = store(t);
      fs.writeFileSync(s.file, raw);
      assert.throws(() => s.of('a'), /повреждён/);
      s.set('a', 'x');
      assert.equal(s.of('a'), 'x');
      const copy = fs.readdirSync(path.dirname(s.file)).find((name) => name.includes('.corrupt-'));
      assert.equal(fs.readFileSync(path.join(path.dirname(s.file), copy!), 'utf8'), raw);
    }
  });
});

const hasZsh = spawnSync('zsh', ['-c', 'true']).status === 0;

for (const shell of ['bash', ...(hasZsh ? ['zsh'] : [])]) {
  describe(`команда перед запуском Claude в ${shell}`, () => {
    const run = (dir: string, command: string, input = '', env: Record<string, string> = {}) => {
      const script = `${PRELAUNCH_GATE}\nprintf 'CLAUDE args=%s pwd=%s foo=%s pre=%s\\n' "$*" "$PWD" "\$FOO" "\$CYBORG_PRELAUNCH"; sh -c 'printf "CHILD foo=%s pre=%s\\n" "$FOO" "$CYBORG_PRELAUNCH"'`;
      const r = spawnSync(shell, ['-c', script, 'cyborg', '--resume', 'id'], { cwd: dir, input, encoding: 'utf8', env: { ...process.env, FOO: 'managed', ...env, CYBORG_PRELAUNCH: command } });
      return { code: r.status, out: r.stdout, err: r.stderr };
    };

    it('переменные команды доходят до claude и сильнее окружения запуска; сама команда в его окружение не уходит', (t) => {
      const dir = tmp(t);
      const r = run(dir, 'export FOO="от команды"');
      assert.equal(r.out, `CLAUDE args=--resume id pwd=${dir} foo=от команды pre=\nCHILD foo=от команды pre=\n`);
    });

    it('подключённый файл не видит аргументов claude и не меняет их, каталог сессии возвращается, set -e и set -u не остаются', (t) => {
      const dir = tmp(t);
      fs.writeFileSync(path.join(dir, 'lib.sh'), 'export FOO="n=$#"\nset -- x y\ncd /\nset -eu\n');
      const r = run(dir, '. ./lib.sh');
      assert.equal(r.code, 0, r.err);
      assert.equal(r.out, `CLAUDE args=--resume id pwd=${dir} foo=n=0 pre=\nCHILD foo=n=0 pre=\n`);
    });

    it('ошибка команды - код и вопрос; Enter запускает claude, закрытый ввод - нет', (t) => {
      const dir = tmp(t);
      const go = run(dir, 'echo причина >&2; (exit 7)', '\n');
      assert.match(go.out, /завершилась с ошибкой \(код 7\)[\s\S]*Enter - всё равно запустить[\s\S]*CLAUDE args=--resume id/);
      assert.match(go.err, /причина/);
      const stop = run(dir, 'false');
      assert.equal(stop.code, 1);
      assert.doesNotMatch(stop.out, /CLAUDE/);
    });

    it('синтаксическая ошибка и неизвестная программа не запускают claude молча', (t) => {
      for (const bad of ['if', 'cyborg-no-such-program']) assert.doesNotMatch(run(tmp(t), bad).out, /CLAUDE/, bad);
    });

    it('кнопка direnv: окружение .envrc загружается, отказ direnv становится ошибкой команды', (t) => {
      const dir = tmp(t);
      const direnv = (body: string) => fs.writeFileSync(path.join(dir, 'direnv'), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
      const env = { PATH: `${dir}:${process.env.PATH}` };
      direnv(`[ "$*" = "export ${shell}" ] && echo "export FOO=\\$'из envrc';"`);
      assert.match(run(dir, direnvCommand(`/bin/${shell}`), '', env).out, /foo=из envrc/);
      direnv('echo "direnv: error .envrc is blocked" >&2; exit 1');
      const blocked = run(dir, direnvCommand(`/bin/${shell}`), '', env);
      assert.match(blocked.out, /код 1/);
      assert.doesNotMatch(blocked.out, /CLAUDE/);
    });
  });
}

describe('команда direnv', () => {
  it('формат экспорта - по оболочке запуска: zsh - zsh, прочие - bash', () => {
    assert.equal(direnvCommand('/bin/zsh'), 'e=$(direnv export zsh) && eval "$e"');
    assert.equal(direnvCommand('/usr/bin/bash'), 'e=$(direnv export bash) && eval "$e"');
  });
});
