import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { AllowedPaths, createPathHandlers, isInside, type PathHandlerDeps } from '../src/main/allowed-paths';
import { listDir, readTextFile, writeTextFile } from '../src/main/files';
import { gitRoot } from '../src/main/git';

const OUTSIDE = /Путь вне репозиториев проектов и каталогов сессий/;

let base: string;
// tmpdir на macOS лежит за ссылкой (/var -> /private/var): физический путь берётся от realpath каталога теста.
beforeEach(() => void (base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cyborg-paths-')))));
afterEach(() => fs.rmSync(base, { recursive: true, force: true }));

const mkdir = (...parts: string[]) => {
  const dir = path.join(base, ...parts);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
};

describe('isInside', () => {
  it('сам каталог, вложенный путь - внутри', () => {
    assert.equal(isInside('/repo', '/repo'), true);
    assert.equal(isInside('/repo/src/a.ts', '/repo'), true);
    assert.equal(isInside('/repo/', '/repo'), true);
  });
  it('сосед с общим префиксом имени, родитель и чужой каталог - снаружи', () => {
    assert.equal(isInside('/repo-evil', '/repo'), false);
    assert.equal(isInside('/repo-evil/a', '/repo'), false);
    assert.equal(isInside('/', '/repo'), false);
    assert.equal(isInside('/etc/hosts', '/repo'), false);
  });
  it('имя, начинающееся с двух точек, - не выход из каталога', () => {
    assert.equal(isInside('/repo/..hidden/a', '/repo'), true);
  });
});

describe('AllowedPaths.allows', () => {
  it('репозиторий, его содержимое и вложенный несуществующий путь (удалённый файл) разрешены', () => {
    const repo = mkdir('repo');
    const allowed = new AllowedPaths(() => [repo]);
    assert.equal(allowed.allows(repo), true);
    assert.equal(allowed.allows(path.join(repo, 'src', 'a.ts')), true);
  });

  it('вне корней, сосед с общим префиксом и корень файловой системы - отказ', () => {
    const repo = mkdir('repo');
    mkdir('repo-evil');
    const allowed = new AllowedPaths(() => [repo]);
    assert.equal(allowed.allows(path.join(base, 'repo-evil')), false);
    assert.equal(allowed.allows(base), false);
    assert.equal(allowed.allows('/'), false);
    assert.equal(allowed.allows('/etc/hosts'), false);
  });

  it('не строка, пустая, относительная, с NUL и с сегментом .. - отказ', () => {
    const repo = mkdir('repo');
    const allowed = new AllowedPaths(() => [repo]);
    for (const bad of [undefined, null, 7, {}, ['/x'], '', 'repo', './repo', `${repo}\0/x`, path.join(repo, '..', 'repo-evil'), `${repo}/a/../../x`]) {
      assert.equal(allowed.allows(bad), false, String(bad));
    }
  });

  it('/repo/link/.. не проходит: строка внутри репозитория, ядро раскрыло бы её по ссылке наружу', () => {
    const repo = mkdir('repo');
    const outside = mkdir('outside', 'deep');
    fs.symlinkSync(outside, path.join(repo, 'link'));
    const allowed = new AllowedPaths(() => [repo]);
    assert.equal(allowed.allows(`${path.join(repo, 'link')}/..`), false);
  });

  it('символьная ссылка внутри репозитория ведёт наружу - читается, как и в самом репозитории', () => {
    const repo = mkdir('repo');
    const outside = mkdir('outside');
    fs.writeFileSync(path.join(outside, 'f.txt'), 'x');
    fs.symlinkSync(outside, path.join(repo, 'link'));
    const allowed = new AllowedPaths(() => [repo]);
    assert.equal(allowed.allows(path.join(repo, 'link')), true);
    assert.equal(allowed.allows(path.join(repo, 'link', 'f.txt')), true);
    assert.equal(allowed.allows(outside), false);
  });

  it('корень назван через символьную ссылку, путь - физическим именем (и наоборот): по физическим путям разрешён', () => {
    const real = mkdir('real');
    fs.writeFileSync(path.join(real, 'a.txt'), '');
    const link = path.join(base, 'link');
    fs.symlinkSync(real, link);
    assert.equal(new AllowedPaths(() => [link]).allows(path.join(real, 'a.txt')), true);
    assert.equal(new AllowedPaths(() => [real]).allows(path.join(link, 'a.txt')), true);
  });

  it('корни считаются при каждой проверке: проект добавлен - путь разрешён, репозиторий убран - отказ', () => {
    const repo = mkdir('repo');
    let roots: string[] = [];
    const allowed = new AllowedPaths(() => roots);
    assert.equal(allowed.allows(repo), false);
    roots = [repo];
    assert.equal(allowed.allows(repo), true);
    roots = [];
    assert.equal(allowed.allows(repo), false);
  });

  it('assert: отказ - исключение с причиной, разрешённый путь проходит', () => {
    const repo = mkdir('repo');
    const allowed = new AllowedPaths(() => [repo]);
    assert.throws(() => allowed.assert('/etc'), OUTSIDE);
    assert.throws(() => allowed.assert(undefined), OUTSIDE);
    assert.doesNotThrow(() => allowed.assert(repo));
  });

  it('grant: выданный каталог разрешён, относительный не выдаётся', () => {
    const picked = mkdir('picked');
    const allowed = new AllowedPaths(() => []);
    allowed.grant('picked');
    allowed.grant(undefined);
    assert.equal(allowed.allows(picked), false);
    allowed.grant(picked);
    assert.equal(allowed.allows(path.join(picked, 'sub')), true);
  });
});

describe('AllowedPaths.trashTarget', () => {
  it('файл и каталог в репозитории - путь для корзины; сам корень, вне корней, .git и несуществующий - отказ', () => {
    const repo = mkdir('repo');
    mkdir('repo', 'src');
    mkdir('repo', '.git');
    fs.writeFileSync(path.join(repo, 'src', 'a.ts'), '');
    const allowed = new AllowedPaths(() => [repo]);
    assert.equal(allowed.trashTarget(path.join(repo, 'src', 'a.ts')), path.join(repo, 'src', 'a.ts'));
    assert.equal(allowed.trashTarget(path.join(repo, 'src')), path.join(repo, 'src'));
    assert.throws(() => allowed.trashTarget(repo), /Корень проекта или сессии не удаляется/);
    assert.throws(() => allowed.trashTarget(mkdir('other')), OUTSIDE);
    assert.throws(() => allowed.trashTarget(path.join(repo, '.git')), /\.git/);
    assert.throws(() => allowed.trashTarget(path.join(repo, 'nope.ts')), /Файл не найден/);
  });
  it('ссылка внутри репозитория уходит в корзину сама, а путь через ссылку на каталог снаружи - отказ', () => {
    const repo = mkdir('repo');
    const outside = mkdir('outside');
    fs.writeFileSync(path.join(outside, 'f'), '');
    fs.symlinkSync(outside, path.join(repo, 'link'));
    const allowed = new AllowedPaths(() => [repo]);
    assert.equal(allowed.trashTarget(path.join(repo, 'link')), path.join(repo, 'link'));
    assert.throws(() => allowed.trashTarget(path.join(repo, 'link', 'f')), OUTSIDE);
  });
});

describe('обработчики каналов fs:* и git:*', () => {
  const setup = (repo: string, live: string[] = []) => {
    const calls: string[] = [];
    const record = (name: string) => (arg: string) => {
      calls.push(`${name}:${arg}`);
      return Promise.resolve(null as never);
    };
    const deps: PathHandlerDeps = {
      allowed: new AllowedPaths(() => [repo, ...live]),
      liveDirs: () => live,
      listDir: (dir) => record('listDir')(dir).then(() => []),
      listFiles: (root) => record('listFiles')(root).then(() => []),
      searchText: (request) => record('searchText')(request.root).then(() => ({ hits: [], truncated: false })),
      searchChanges: (request) => record('searchChanges')(request.root).then(() => ({ hits: [], truncated: false })),
      readTextFile: (file) => record('readTextFile')(file).then(() => ({ content: '' })),
      writeTextFile: (file) => record('writeTextFile')(file).then(() => ({ saved: true as const })),
      gitRoot: (dir) => record('gitRoot')(dir).then(() => path.dirname(dir)),
      gitBranch: record('gitBranch'),
      gitStatus: (root) => record('gitStatus')(root).then(() => ({})),
      gitHeadContent: record('gitHeadContent'),
    };
    return { handlers: createPathHandlers(deps), calls, deps };
  };

  it('каждый канал отказывает вне репозиториев, не доходя до файловой системы и git', async () => {
    const repo = mkdir('repo');
    const { handlers, calls } = setup(repo);
    for (const outside of ['/etc', '/etc/hosts', path.dirname(repo), `${repo}-evil`, undefined, 42]) {
      await assert.rejects(async () => handlers.list(outside), OUTSIDE);
      await assert.rejects(async () => handlers.files(outside), OUTSIDE);
      await assert.rejects(async () => handlers.read(outside), OUTSIDE);
      await assert.rejects(async () => handlers.root(outside), OUTSIDE);
      await assert.rejects(async () => handlers.branch(outside), OUTSIDE);
      await assert.rejects(async () => handlers.status(outside), OUTSIDE);
      await assert.rejects(async () => handlers.headContent(outside), OUTSIDE);
    }
    assert.deepEqual(calls, []);
  });

  it('в репозитории проекта все семь каналов отвечают', async () => {
    const repo = mkdir('repo');
    const { handlers, calls } = setup(repo);
    const file = path.join(repo, 'a.ts');
    await handlers.list(repo);
    await handlers.files(repo);
    await handlers.read(file);
    await handlers.root(repo);
    await handlers.branch(repo);
    await handlers.status(repo);
    await handlers.headContent(file);
    assert.deepEqual(calls.map((c) => c.split(':')[0]), ['listDir', 'listFiles', 'readTextFile', 'gitRoot', 'gitBranch', 'gitStatus', 'gitHeadContent']);
  });

  it('каналы поиска: путь вне репозиториев и негодный аргумент отклоняются до git, в репозитории - отвечают', async () => {
    const repo = mkdir('repo');
    const { handlers, calls } = setup(repo);
    const options = { regex: false, caseSensitive: false, wholeWord: false };
    for (const outside of ['/etc', path.dirname(repo), `${repo}-evil`]) {
      await assert.rejects(async () => handlers.searchText({ root: outside, query: 'x', options }), OUTSIDE);
      await assert.rejects(async () => handlers.searchChanges({ root: outside, query: 'x', options }), OUTSIDE);
    }
    for (const bad of [undefined, 42, { root: repo }, { root: repo, query: '', options }, { root: repo, query: 'x', options: { regex: 1 } }]) {
      await assert.rejects(async () => handlers.searchText(bad), /Некорректные аргументы поиска/);
      await assert.rejects(async () => handlers.searchChanges(bad), /Некорректные аргументы поиска/);
    }
    assert.deepEqual(calls, []);
    await handlers.searchText({ root: repo, query: 'x', options });
    await handlers.searchChanges({ root: repo, query: 'x', options });
    assert.deepEqual(calls, [`searchText:${repo}`, `searchChanges:${repo}`]);
  });

  it('сессия ушла из репозиториев (cd): её cwd и git-корень разрешены, соседний каталог - нет', async () => {
    const repo = mkdir('repo');
    const elsewhere = mkdir('elsewhere', 'proj', 'sub');
    const root = path.dirname(elsewhere);
    mkdir('elsewhere', 'proj', '.git');
    const { handlers } = setup(repo, [elsewhere]);
    await assert.doesNotReject(async () => handlers.list(elsewhere));
    await assert.rejects(async () => handlers.status(root), OUTSIDE);
    assert.equal(await handlers.root(elsewhere), root);
    await assert.doesNotReject(async () => handlers.status(root));
    await assert.doesNotReject(async () => handlers.list(path.join(root, 'sub')));
    await assert.rejects(async () => handlers.list(path.dirname(root)), OUTSIDE);
  });

  it('корень каталога, не принадлежащего сессии, не выдаётся: родитель выбранного каталога остаётся закрытым', async () => {
    const repo = mkdir('repo');
    const picked = mkdir('home', 'proj');
    mkdir('home', '.git');
    const { handlers } = setup(repo);
    assert.equal(handlers.picked(picked), picked);
    assert.equal(await handlers.root(picked), path.dirname(picked));
    await assert.rejects(async () => handlers.status(path.dirname(picked)), OUTSIDE);
  });

  it('fs:write: только существующий Markdown в физических границах репозитория и вне .git', async () => {
    const repo = mkdir('repo');
    const outside = mkdir('outside');
    mkdir('repo', '.git');
    const put = (file: string) => (fs.writeFileSync(file, 'x'), file);
    const doc = put(path.join(repo, 'README.md'));
    const upper = put(path.join(repo, 'Notes.MARKDOWN'));
    const code = put(path.join(repo, 'a.ts'));
    const inGit = put(path.join(repo, '.git', 'note.md'));
    const foreign = put(path.join(outside, 'secret.md'));
    fs.symlinkSync(foreign, path.join(repo, 'link.md'));
    fs.symlinkSync(code, path.join(repo, 'code.md'));
    const { handlers, calls } = setup(repo);
    const write = (file: unknown, extra: object = {}) => handlers.write({ file, content: 'new', base: 'x', ...extra });
    await assert.rejects(async () => write(foreign), OUTSIDE);
    await assert.rejects(async () => write(path.join(repo, 'link.md')), OUTSIDE);
    await assert.rejects(async () => write(`${repo}/../outside/secret.md`), OUTSIDE);
    await assert.rejects(async () => write(code), /только Markdown/);
    await assert.rejects(async () => write(path.join(repo, 'code.md')), /только Markdown/);
    await assert.rejects(async () => write(inGit), /\.git/);
    await assert.rejects(async () => write(path.join(repo, 'new.md')), /Файл не найден/);
    for (const bad of [undefined, 42, { file: doc }, { file: doc, content: 1, base: '' }, { file: doc, content: '', base: '', force: 'yes' }]) {
      await assert.rejects(async () => handlers.write(bad), /Некорректная запись файла/);
    }
    assert.deepEqual(calls, []);
    await write(doc);
    await write(upper, { force: true });
    assert.deepEqual(calls, [`writeTextFile:${doc}`, `writeTextFile:${upper}`]);
  });

  it('каталог, выбранный в диалоге, доступен до сохранения проекта; отмена диалога ничего не выдаёт', async () => {
    const repo = mkdir('repo');
    const picked = mkdir('picked');
    const { handlers } = setup(repo);
    await assert.rejects(async () => handlers.root(picked), OUTSIDE);
    assert.equal(handlers.picked(null), null);
    await assert.rejects(async () => handlers.root(picked), OUTSIDE);
    assert.equal(handlers.picked(picked), picked);
    await assert.doesNotReject(async () => handlers.root(picked));
  });
});

describe('корень от настоящего git', () => {
  const git = (cwd: string, ...args: string[]) =>
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'protocol.file.allow=always', '-C', cwd, ...args], { stdio: 'pipe' });
  const init = (...parts: string[]) => {
    const dir = mkdir(...parts);
    git(dir, 'init', '-q', '-b', 'main');
    git(dir, 'commit', '-q', '--allow-empty', '-m', 'init');
    return dir;
  };
  /** Настоящие git и файлы; проектов нет, разрешены только каталоги живых сессий. */
  const session = (live: string[]) =>
    createPathHandlers({ allowed: new AllowedPaths(() => live), liveDirs: () => live, listDir, readTextFile, writeTextFile, gitRoot } as unknown as PathHandlerDeps);

  for (const [name, target] of [
    ['посторонний каталог', () => mkdir('private')],
    ['каталог над репозиторием', () => base],
  ] as const) {
    it(`core.worktree на ${name} не добавляет его в разрешённые`, async () => {
      const repo = init('downloads', 'repo');
      const foreign = target();
      const note = path.join(mkdir('private'), 'note.md');
      fs.writeFileSync(note, 'личное\n');
      git(repo, 'config', 'core.worktree', foreign);
      const handlers = session([repo]);

      // Ответа нет и диалогу выбора каталога: чужой путь не станет репозиторием проекта.
      assert.equal(await handlers.root(repo), null);
      assert.throws(() => handlers.list(foreign), OUTSIDE);
      assert.throws(() => handlers.read(note), OUTSIDE);
      assert.throws(() => handlers.write({ file: note, content: 'x', base: 'личное\n' }), OUTSIDE);
      assert.equal(fs.readFileSync(note, 'utf8'), 'личное\n');
    });
  }

  it('корень из подкаталога, связанного дерева и подмодуля разрешается', async () => {
    const repo = init('repo');
    const inner = init('inner');
    git(repo, 'submodule', 'add', '-q', inner, 'sub');
    git(repo, 'commit', '-qm', 'sub');
    const tree = path.join(base, 'tree');
    git(repo, 'worktree', 'add', '-q', '--detach', tree);
    for (const root of [repo, path.join(repo, 'sub'), tree]) {
      const dir = path.join(root, 'deep');
      fs.mkdirSync(dir);
      const handlers = session([dir]);
      assert.equal(await handlers.root(dir), root);
      await assert.doesNotReject(async () => handlers.list(root));
    }
  });
});
