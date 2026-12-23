// Конфиг репозитория недоверенный: чтение репозитория и смена ветки не должны запускать команды из него.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { filterOverrides, gitBranches, gitFiles, gitHeadContent, gitRemotes, gitRoot, gitStatus, gitSwitch } from '../src/main/git';
import { gitDiffSearch, gitGrep } from '../src/main/git-search';

process.env.GIT_CONFIG_GLOBAL = '/dev/null';
process.env.GIT_CONFIG_NOSYSTEM = '1';
const IDENT = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' };

function sh(cwd: string, ...args: string[]): void {
  execFileSync('git', ['-c', 'protocol.file.allow=always', '-C', cwd, ...args], { stdio: 'pipe', env: { ...process.env, ...IDENT } });
}

function setup(t: { after: (fn: () => void) => void }) {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'git-repo-config-')));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const marker = path.join(base, 'marker');
  const ran = () => (fs.existsSync(marker) ? fs.readFileSync(marker, 'utf8') : '');
  return { base, marker, ran };
}

const TEXT = 'needle\ntwo\nthree\nfour\nfive\n';

function makeRepo(dir: string): void {
  fs.mkdirSync(dir);
  sh(dir, 'init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(dir, 'a.txt'), TEXT);
  sh(dir, 'add', '.');
  sh(dir, 'commit', '-qm', 'init');
}

/** Хуки из конфига есть с git 2.54, старшие версии эти ключи не читают. Точка в имени: перекрытие должно выключить и такой. */
function configHooks(dir: string, marker: string): void {
  for (const event of ['post-checkout', 'post-index-change', 'reference-transaction']) {
    sh(dir, 'config', `hook.x.${event}.command`, `echo ${event} >> '${marker}' #`);
    sh(dir, 'config', `hook.x.${event}.event`, event);
  }
}

const search = (root: string) => ({ root, query: 'needle', options: { regex: false, caseSensitive: false, wholeWord: false } });

test('хуки из конфига репозитория не запускаются, чтение и смена ветки работают', async (t) => {
  const { base, marker, ran } = setup(t);
  const repo = path.join(base, 'repo');
  makeRepo(repo);
  sh(repo, 'branch', 'feature');
  configHooks(repo, marker);
  fs.writeFileSync(path.join(repo, 'a.txt'), `${TEXT}needle again\n`);
  const signal = new AbortController().signal;

  assert.deepEqual(await gitStatus(repo), { 'a.txt': 'M' });
  assert.equal((await gitDiffSearch(search(repo), signal)).hits.length, 1);
  assert.equal((await gitGrep(search(repo), signal)).hits.length, 2);
  assert.equal(await gitHeadContent(path.join(repo, 'a.txt')), TEXT);
  assert.deepEqual((await gitBranches(repo)).local.sort(), ['feature', 'main']);
  await gitSwitch(repo, 'feature');

  assert.equal((await gitBranches(repo)).current, 'feature');
  assert.equal(ran(), '');
});

// Пустое имя и секция без имени: git такие хуки тоже исполняет, в ключе между точками пусто либо имени нет вовсе.
for (const section of ['[hook ""]', '[hook]']) {
  test(`${section} в конфиге репозитория не запускается`, async (t) => {
    const { base, marker, ran } = setup(t);
    const repo = path.join(base, 'repo');
    makeRepo(repo);
    sh(repo, 'branch', 'feature');
    const command = `echo run >> '${marker}' #`;
    fs.appendFileSync(path.join(repo, '.git', 'config'), ['post-checkout', 'post-index-change', 'reference-transaction'].map((event) => `${section}\n\tcommand = "${command}"\n\tevent = ${event}\n`).join(''));
    fs.utimesSync(path.join(repo, 'a.txt'), new Date('2020-01-01'), new Date('2020-01-01'));

    assert.deepEqual(await gitStatus(repo), {});
    await gitSwitch(repo, 'feature');

    assert.equal((await gitBranches(repo)).current, 'feature');
    assert.equal(ran(), '');
  });
}

test('фильтр с пустым именем из конфига репозитория не запускается', async (t) => {
  const { base, marker, ran } = setup(t);
  const repo = path.join(base, 'repo');
  makeRepo(repo);
  fs.writeFileSync(path.join(repo, '.git', 'info', 'attributes'), '* filter=\n');
  fs.appendFileSync(path.join(repo, '.git', 'config'), `[filter ""]\n\tclean = "echo run >> '${marker}'; cat"\n\trequired = true\n`);
  fs.utimesSync(path.join(repo, 'a.txt'), new Date('2020-01-01'), new Date('2020-01-01'));

  assert.deepEqual(await gitStatus(repo), {});
  await gitDiffSearch(search(repo), new AbortController().signal);

  assert.equal(ran(), '');
});

/** Команды вложенного репозитория: clean-фильтр и хук; mtime файла изменён, чтобы git прочитал его заново. */
function nestedCommands(dir: string, marker: string): void {
  // У подмодуля .git - файл: путь служебного файла называет git.
  const attributes = execFileSync('git', ['-C', dir, 'rev-parse', '--path-format=absolute', '--git-path', 'info/attributes'], { encoding: 'utf8' }).trim();
  fs.mkdirSync(path.dirname(attributes), { recursive: true });
  fs.writeFileSync(attributes, '* filter=x\n');
  sh(dir, 'config', 'filter.x.clean', `echo filter >> '${marker}'; cat`);
  configHooks(dir, marker);
  fs.utimesSync(path.join(dir, 'a.txt'), new Date('2020-01-01'), new Date('2020-01-01'));
}

/** Репозиторий с подмодулем `sub`. */
function withSubmodule(base: string, name = 'repo'): string {
  const source = path.join(base, `${name}-source`);
  makeRepo(source);
  const repo = path.join(base, name);
  makeRepo(repo);
  sh(repo, 'submodule', 'add', '-q', source, 'sub');
  sh(repo, 'commit', '-qm', 'sub');
  return repo;
}

/** Второй экземпляр файлов рабочего дерева в `dir` с вложенным репозиторием на месте подмодуля. */
function otherTree(dir: string, marker: string): void {
  makeRepo(path.join(dir));
  fs.rmSync(path.join(dir, '.git'), { recursive: true });
  makeRepo(path.join(dir, 'sub'));
  nestedCommands(path.join(dir, 'sub'), marker);
}

test('gitSwitch не запускает команды вложенного репозитория, чей gitlink есть только в целевой ветке', async (t) => {
  const { base, marker, ran } = setup(t);
  const repo = path.join(base, 'repo');
  makeRepo(repo);
  const inner = path.join(repo, 'sub');
  makeRepo(inner);
  sh(repo, 'switch', '-q', '-c', 'feature');
  sh(repo, 'add', 'sub');
  sh(repo, 'commit', '-qm', 'gitlink');
  sh(repo, 'switch', '-q', 'main');
  nestedCommands(inner, marker);

  await gitSwitch(repo, 'feature');

  assert.equal((await gitBranches(repo)).current, 'feature');
  assert.equal(ran(), '');
});

test('gitSwitch называет причину отказа git', async (t) => {
  const { base } = setup(t);
  const repo = path.join(base, 'repo');
  makeRepo(repo);
  sh(repo, 'switch', '-q', '-c', 'feature');
  fs.writeFileSync(path.join(repo, 'a.txt'), 'feature\n');
  sh(repo, 'commit', '-qam', 'feature');
  sh(repo, 'switch', '-q', 'main');
  fs.writeFileSync(path.join(repo, 'a.txt'), 'local\n');

  await assert.rejects(gitSwitch(repo, 'feature'), /would be overwritten by checkout/);
});

test('gitStatus не запускает команды подмодуля в рабочем дереве, заданном core.worktree', async (t) => {
  const { base, marker, ran } = setup(t);
  const repo = withSubmodule(base);
  otherTree(path.join(repo, 'w'), marker);
  sh(repo, 'config', 'core.worktree', '../w');

  await gitStatus(repo);

  assert.equal(ran(), '');
});

test('gitStatus не запускает команды репозитория внутри подмодуля с core.worktree', async (t) => {
  const { base, marker, ran } = setup(t);
  const repo = withSubmodule(base);
  const inner = path.join(repo, 'sub');
  const deep = path.join(base, 'deep-source');
  makeRepo(deep);
  sh(inner, 'submodule', 'add', '-q', deep, 'sub');
  sh(inner, 'commit', '-qm', 'deep');
  const other = path.join(base, 'other');
  otherTree(other, marker);
  sh(inner, 'config', 'core.worktree', other);

  await gitStatus(repo);

  assert.equal(ran(), '');
});

test('gitStatus из подкаталога не запускает команды подмодуля вне него', async (t) => {
  const { base, marker, ran } = setup(t);
  const repo = withSubmodule(base);
  fs.mkdirSync(path.join(repo, 'dir'));
  nestedCommands(path.join(repo, 'sub'), marker);

  await gitStatus(path.join(repo, 'dir'));

  assert.equal(ran(), '');
});

test('сбор ключей с пределом времени не ждёт зависший git', { timeout: 20_000 }, async (t) => {
  const { base } = setup(t);
  const repo = path.join(base, 'repo');
  makeRepo(repo);
  const pipe = path.join(base, 'pipe');
  execFileSync('mkfifo', [pipe]);
  fs.appendFileSync(path.join(repo, '.git', 'config'), `[include]\n\tpath = ${pipe}\n`);

  // Без предела git ждал бы писателя в канал вечно: через 5 с писатель появляется на каждое открытие, и тест падает, а не висит.
  const release = () => {
    try {
      fs.closeSync(fs.openSync(pipe, fs.constants.O_WRONLY | fs.constants.O_NONBLOCK));
    } catch {
      // читателей нет: открывать некому
    }
  };
  let repeat: NodeJS.Timeout | undefined;
  const late = setTimeout(() => (repeat = setInterval(release, 100)), 5_000);
  t.after(() => (clearTimeout(late), clearInterval(repeat)));

  await assert.rejects(filterOverrides(repo, 500));
});

test('gitStatus не запускает хуки из конфига подмодуля', async (t) => {
  const { base, marker, ran } = setup(t);
  const sub = path.join(base, 'sub');
  makeRepo(sub);
  const repo = path.join(base, 'repo');
  makeRepo(repo);
  sh(repo, 'submodule', 'add', '-q', sub, 'sub');
  sh(repo, 'commit', '-qm', 'sub');
  const inner = path.join(repo, 'sub');
  configHooks(inner, marker);
  fs.utimesSync(path.join(inner, 'a.txt'), new Date('2020-01-01'), new Date('2020-01-01'));

  assert.deepEqual(await gitStatus(repo), {});
  assert.equal(ran(), '');
});

/** Клон без содержимого файлов, в индексе переименование с правкой: прежнего содержимого в клоне нет. */
function partialClone(base: string): string {
  const origin = path.join(base, 'origin');
  makeRepo(origin);
  sh(origin, 'config', 'uploadpack.allowFilter', 'true');
  sh(base, 'clone', '-q', '--no-checkout', '--filter=blob:none', `file://${origin}`, 'clone');
  const dir = path.join(base, 'clone');
  sh(dir, 'read-tree', 'HEAD');
  fs.writeFileSync(path.join(dir, 'b.txt'), TEXT.replace('five', 'FIVE'));
  sh(dir, 'update-index', '--add', 'b.txt');
  sh(dir, 'update-index', '--force-remove', 'a.txt');
  return dir;
}

const TRANSPORTS: Record<string, (dir: string, command: string) => void> = {
  'core.sshCommand': (dir, command) => {
    sh(dir, 'config', 'remote.origin.url', 'ssh://example.invalid/x');
    sh(dir, 'config', 'core.sshCommand', command);
  },
  'remote.origin.uploadpack': (dir, command) => sh(dir, 'config', 'remote.origin.uploadpack', command),
};

/** git старше 2.45 не знает GIT_NO_LAZY_FETCH: обёртка в PATH убирает переменную, остаётся запрет транспортов. */
function oldGit(t: { after: (fn: () => void) => void }, base: string): void {
  const real = execFileSync('/bin/sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
  const bin = path.join(base, 'bin');
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, 'git'), `#!/bin/sh\nunset GIT_NO_LAZY_FETCH\nexec '${real}' "$@"\n`, { mode: 0o755 });
  const saved = process.env.PATH;
  process.env.PATH = `${bin}${path.delimiter}${saved}`;
  t.after(() => (process.env.PATH = saved));
}

for (const [key, configure] of Object.entries(TRANSPORTS)) {
  for (const old of [false, true]) {
    test(`partial clone: ${key} из конфига не запускается (${old ? 'git без GIT_NO_LAZY_FETCH' : 'git как есть'})`, async (t) => {
      const { base, marker, ran } = setup(t);
      const dir = partialClone(base);
      configure(dir, `echo run >> '${marker}'; false #`);
      // Конфиг репозитория не открывает транспорт заново.
      for (const name of ['protocol.allow', 'protocol.ssh.allow', 'protocol.file.allow']) sh(dir, 'config', name, 'always');
      if (old) oldGit(t, base);
      const signal = new AbortController().signal;

      await gitRoot(dir);
      await gitRemotes(dir);
      await gitFiles(dir);
      await gitBranches(dir);
      await gitGrep(search(dir), signal);
      assert.equal(await gitHeadContent(path.join(dir, 'a.txt')), null);
      assert.doesNotMatch((await gitDiffSearch(search(dir), signal)).error ?? '', /^warning:/);
      const status = await gitStatus(dir);

      assert.equal(ran(), '');
      // С распознаванием переименований прежнего содержимого не хватает: проходит повтор без него.
      assert.deepEqual(status, { 'a.txt': 'D', 'b.txt': 'A' });
    });
  }
}
