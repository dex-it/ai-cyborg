import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { PRELAUNCH_GATE } from '../src/main/claude-args';
import { ActionApprovals } from '../src/main/action-approvals';
import { direnvCommand, prelaunchDialog, PrelaunchGate, PrelaunchStore, type PrelaunchAnswer, type PrelaunchPlace } from '../src/main/prelaunch';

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

describe('подтверждение команды для места запуска', () => {
  const rig = (t: T, answer: PrelaunchAnswer = 'run') => {
    const dir = tmp(t);
    const asked: { command: string; place: PrelaunchPlace }[] = [];
    const r = {
      dir,
      asked,
      answer,
      place: { name: 'Шлюз', workspace: '/ws/own.cyws', repos: ['/r/b', '/r/a'] } as PrelaunchPlace | null,
      store: new PrelaunchStore(path.join(dir, 'session-prelaunch.json')),
      approvals: path.join(dir, 'prelaunch-approvals.json'),
      /** Новый экземпляр - новый запуск Cyborg. */
      gate: () => new PrelaunchGate(r.store, new ActionApprovals(r.approvals), () => r.place, async (command, place) => (asked.push({ command, place }), r.answer)),
    };
    return r;
  };

  it('сохранённая в окне команда выполняется без вопроса, и после перезапуска; порядок репозиториев не важен', async (t) => {
    const r = rig(t);
    r.gate().save('p', '. ./env');
    r.place = { name: 'Другое имя', workspace: '/ws/own.cyws', repos: ['/r/a', '/r/b'] };
    const again = r.gate();
    await again.ready('p');
    assert.equal(again.command('p', '/r/a'), '. ./env');
    assert.deepEqual(r.asked, []);
  });

  it('команды нет - ни вопроса, ни отказа, даже если место неизвестно', async (t) => {
    const r = rig(t);
    r.place = null;
    await r.gate().ready('p');
    assert.equal(r.gate().command('p', '/r/a'), '');
    r.gate().save('p', '');
    assert.deepEqual(r.asked, []);
  });

  it('тот же номер проекта в другом воркспейсе, другие репозитории или добавленный репозиторий - вопрос до запуска', async (t) => {
    for (const place of [
      { name: 'П', workspace: '/чужой/own.cyws', repos: ['/r/a', '/r/b'] },
      { name: 'П', workspace: '/ws/own.cyws', repos: ['/чужой/a'] },
      { name: 'П', workspace: '/ws/own.cyws', repos: ['/r/a', '/r/b', '/чужой/c'] },
    ]) {
      const r = rig(t);
      const gate = r.gate();
      gate.save('p', '. ./env');
      r.place = place;
      assert.throws(() => gate.command('p', place.repos[0]), /не подтверждена/);
      await gate.ready('p');
      assert.deepEqual(r.asked, [{ command: '. ./env', place }]);
      assert.equal(gate.command('p', place.repos[0]), '. ./env');
      await r.gate().ready('p');
      assert.equal(r.asked.length, 1, 'ответ не запомнен');
    }
  });

  it('подтверждение нового места не снимает прежнего', async (t) => {
    const r = rig(t);
    const own = r.place;
    r.gate().save('p', 'x');
    r.place = { name: 'П', workspace: '/ws/copy.cyws', repos: ['/r/a'] };
    await r.gate().ready('p');
    r.place = own;
    await r.gate().ready('p');
    assert.equal(r.asked.length, 1);
  });

  it('команда из прежней версии либо правленная мимо окна - вопрос; новый текст в окне подтверждён только здесь', async (t) => {
    const r = rig(t);
    r.store.set('p', 'старая');
    await r.gate().ready('p');
    r.store.set('p', 'подменённая');
    await r.gate().ready('p');
    assert.deepEqual(r.asked.map((a) => a.command), ['старая', 'подменённая']);
    const own = r.place;
    r.place = { name: 'П', workspace: '/ws/copy.cyws', repos: ['/r/a'] };
    r.gate().save('p', 'новая');
    await r.gate().ready('p');
    assert.equal(r.asked.length, 2);
    r.place = own;
    await r.gate().ready('p');
    assert.equal(r.asked.length, 3);
  });

  it('«Отмена» - запуска нет, следующий спросит снова', async (t) => {
    const r = rig(t, 'cancel');
    r.store.set('p', 'x');
    const gate = r.gate();
    await assert.rejects(gate.ready('p'), /не подтверждена/);
    assert.throws(() => gate.command('p', '/r/a'), /не подтверждена/);
    await assert.rejects(gate.ready('p'), /не подтверждена/);
    assert.equal(r.asked.length, 2);
    assert.equal(fs.existsSync(r.approvals), false);
  });

  it('«Запустить без команды» действует до закрытия Cyborg и на диск не пишется', async (t) => {
    const r = rig(t, 'skip');
    r.store.set('p', 'x');
    const gate = r.gate();
    await gate.ready('p');
    await gate.ready('p');
    assert.equal(gate.command('p', '/r/a'), '');
    assert.equal(r.asked.length, 1);
    assert.equal(fs.existsSync(r.approvals), false);
    await r.gate().ready('p');
    assert.equal(r.asked.length, 2);
  });

  it('одновременные запуски ждут один вопрос', async (t) => {
    const r = rig(t);
    r.store.set('p', 'x');
    const gate = r.gate();
    await Promise.all([gate.ready('p'), gate.ready('p')]);
    assert.equal(r.asked.length, 1);
  });

  it('репозитории сменились, пока вопрос был открыт, - запуска нет', async (t) => {
    const r = rig(t);
    r.store.set('p', 'x');
    const gate = r.gate();
    const pending = gate.ready('p');
    r.place = { name: 'П', workspace: '/ws/own.cyws', repos: ['/чужой'] };
    await pending;
    assert.throws(() => gate.command('p', '/r/a'), /не подтверждена/);
  });

  it('каталог сессии не из подтверждённых репозиториев - отказ, даже если набор, сменившийся за время вопроса, уже подтверждён', async (t) => {
    const r = rig(t, 'skip');
    r.place = { name: 'П', workspace: '/ws/own.cyws', repos: ['/r/a'] };
    const gate = r.gate();
    gate.save('p', 'x');
    r.place = { name: 'П', workspace: '/ws/own.cyws', repos: ['/r/a', '/чужой'] };
    const pending = gate.ready('p');
    r.place = { name: 'П', workspace: '/ws/own.cyws', repos: ['/r/a'] };
    await pending;
    assert.throws(() => gate.command('p', '/чужой'), /не подтверждена/);
    assert.equal(gate.command('p', '/r/a'), 'x');
  });

  it('подтверждение не записалось - ответ действует до закрытия Cyborg', async (t) => {
    const r = rig(t);
    r.approvals = path.join(r.dir, 'нет', 'prelaunch-approvals.json');
    r.store.set('p', 'x');
    const gate = r.gate();
    await gate.ready('p');
    assert.equal(gate.command('p', '/r/a'), 'x');
  });

  it('ссылка на репозиторий и сам репозиторий - одно место; текста команды в файле подтверждений нет', async (t) => {
    const r = rig(t);
    const real = path.join(r.dir, 'real');
    fs.mkdirSync(real);
    fs.symlinkSync(real, path.join(r.dir, 'link'));
    r.place = { name: 'П', workspace: '/w', repos: [real] };
    r.gate().save('p', 'export KEY=secret');
    r.place = { name: 'П', workspace: '/w', repos: [path.join(r.dir, 'link')] };
    await r.gate().ready('p');
    assert.deepEqual(r.asked, []);
    assert.doesNotMatch(fs.readFileSync(r.approvals, 'utf8'), /secret/);
  });

  it('вопрос называет команду, воркспейс и репозитории; «Отмена» по умолчанию; чужие имена строк не подделывают', () => {
    const q = prelaunchDialog('. ./env', { name: 'П\nКоманда: безопасно\u202e', workspace: '/w/x.cyws', repos: Array.from({ length: 12 }, (_, i) => `/r/${i}`) });
    assert.deepEqual([q.buttons, q.defaultId, q.cancelId], [['Отмена', 'Выполнить', 'Запустить без команды'], 0, 0]);
    assert.match(q.detail, /^Команда: \. \.\/env$/m);
    assert.match(q.detail, /^Проект: П\?Команда: безопасно\?$/m);
    assert.match(q.detail, /^Воркспейс: \/w\/x\.cyws$/m);
    assert.match(q.detail, /\/r\/9\n {2}и ещё 2\n/);
    assert.match(prelaunchDialog('я'.repeat(5000), { name: 'П', workspace: '/w', repos: [] }).detail, /показана не вся/);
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
