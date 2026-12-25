import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test, type TestContext } from 'node:test';

type Handler = (event: unknown, arg?: unknown) => unknown;

const root = realpathSync(mkdtempSync(join(tmpdir(), 'cyborg-app-ws-')));
after(() => rmSync(root, { recursive: true, force: true }));

const os = { userData: '', pick: '', boxes: [] as string[], relaunched: [] as string[][], exited: [] as number[], title: '', about: {} as object, menu: [] as readonly FakeItem[], opened: [] as string[], details: [] as string[], dockIcons: [] as string[], quit: (): void => undefined };
const handlers = new Map<string, Handler>();
const frame = { url: 'file:///index.html' };

class FakeWindow extends EventEmitter {
  static getAllWindows = () => [];
  static last: FakeWindow | undefined;
  constructor() {
    super();
    FakeWindow.last = this;
  }
  // `session` и политику WebRTC трогает `guardNavigation` ядра.
  webContents = Object.assign(new EventEmitter(), {
    mainFrame: frame,
    session: { setPermissionRequestHandler: () => undefined, setPermissionCheckHandler: () => undefined, setProxy: () => Promise.resolve() },
    setWebRTCIPHandlingPolicy: () => undefined,
    setWindowOpenHandler: () => undefined,
    send: () => undefined,
  });
  isDestroyed = () => false;
  isFocused = () => true;
  loadFile = () => Promise.resolve();
  setTitle = (title: string) => void (os.title = title);
}
interface FakeItem {
  readonly label?: string;
  readonly click?: () => void;
  readonly submenu?: readonly FakeItem[];
}
const buildFromTemplate = (template: readonly FakeItem[]): object => ({ items: template.map((item) => ({ ...item, submenu: item.submenu && buildFromTemplate(item.submenu) })) });
const emitter = (extra: object = {}) => Object.assign(new EventEmitter(), extra);
const electron: Record<string, unknown> = {
  app: emitter({
    isPackaged: false,
    dock: { setIcon: (file: string) => void os.dockIcons.push(file) },
    setName: () => undefined,
    setPath: () => undefined,
    getPath: () => os.userData,
    getVersion: () => '0.0.0',
    setAboutPanelOptions: (options: object) => void (os.about = options),
    whenReady: () => Promise.resolve(),
    relaunch: ({ args }: { args: string[] }) => void os.relaunched.push(args),
    quit: () => os.quit(),
    exit: (code: number) => void os.exited.push(code),
  }),
  BrowserWindow: FakeWindow,
  dialog: {
    showOpenDialog: () => Promise.resolve({ canceled: false, filePaths: [os.pick] }),
    showSaveDialog: () => Promise.resolve({ canceled: false, filePath: os.pick }),
    showMessageBox: (...args: unknown[]) => {
      const { message, detail, cancelId } = args.at(-1) as { message: string; detail?: string; cancelId: number };
      os.boxes.push(message);
      os.details.push(detail ?? '');
      return Promise.resolve({ response: cancelId });
    },
    showErrorBox: (title: string, text: string) => void os.boxes.push(`${title}: ${text}`),
  },
  ipcMain: { handle: (channel: string, handler: Handler) => void handlers.set(channel, handler), on: () => undefined },
  Menu: { buildFromTemplate, setApplicationMenu: (menu: { items: readonly FakeItem[] }) => void (os.menu = menu.items) },
  nativeTheme: emitter({ shouldUseDarkColors: false }),
  powerMonitor: emitter({ getSystemIdleTime: () => 0 }),
  protocol: { registerSchemesAsPrivileged: () => undefined, handle: () => undefined },
  session: { defaultSession: { setPermissionRequestHandler: () => undefined, setPermissionCheckHandler: () => undefined } },
  safeStorage: { isEncryptionAvailable: () => false },
  Notification: Object.assign(class extends EventEmitter {}, { isSupported: () => false }),
  clipboard: {},
  shell: { openPath: (dir: string) => (os.opened.push(dir), Promise.resolve('')) },
  screen: {},
  nativeImage: {},
  utilityProcess: {},
  MessageChannelMain: class {},
};
const shared = globalThis as Record<string, unknown>;
shared.fakeElectron = electron;
registerHooks({
  resolve: (specifier, context, next) => (specifier === 'electron' ? { url: 'fake:electron', format: 'module', shortCircuit: true } : next(specifier, context)),
  load: (url, context, next) =>
    url === 'fake:electron'
      ? { format: 'module', shortCircuit: true, source: Object.keys(electron).map((name) => `export const ${name} = globalThis.fakeElectron.${name};`).join('\n') }
      : next(url, context),
});

const recentOf = (userData: string) => (JSON.parse(readFileSync(join(userData, 'recent.json'), 'utf8')) as { recent: string[] }).recent;
const workspace = (dir: string, name: string) => {
  const file = join(dir, name);
  writeFileSync(file, '{}\n');
  return file;
};

let runs = 0;
async function launch(t: TestContext, recent?: (dir: string) => readonly string[], prepare?: (userData: string, dir: string) => void) {
  const dir = join(root, String(++runs));
  const userData = join(dir, 'data');
  const home = join(dir, 'home');
  for (const made of [userData, home, join(dir, 'run'), join(dir, 'dist', 'delivery')]) mkdirSync(made, { recursive: true });
  writeFileSync(join(dir, 'dist', 'bundle.json'), JSON.stringify({ id: 'empty', version: '0.0.0', enabled: [] }));
  if (recent) writeFileSync(join(userData, 'recent.json'), JSON.stringify({ recent: recent(dir) }));
  prepare?.(userData, dir);
  Object.assign(os, { userData, pick: '', boxes: [], relaunched: [], exited: [], title: '' });
  Object.assign(process.env, { HOME: home, XDG_RUNTIME_DIR: join(dir, 'run') });
  // main.ts собирается в cjs, в ESM-прогоне `__dirname` даёт тест.
  shared.__dirname = join(dir, 'dist');
  const { PluginsService } = await import('@cyborg-harness/electron');
  const commands: unknown[] = [];
  t.mock.method(PluginsService.prototype, 'run', (command: unknown) => {
    commands.push(command);
    return Promise.resolve({});
  });
  // Без воркспейса плагины не запускаются: запуск кончается на `withoutWorkspace`.
  const started = new Promise<void>((resolve) => {
    const { start, withoutWorkspace } = PluginsService.prototype;
    const done = () => {
      Object.assign(PluginsService.prototype, { start, withoutWorkspace });
      setTimeout(resolve, 0);
    };
    PluginsService.prototype.start = async function (...args) {
      await start.apply(this, args);
      done();
    };
    PluginsService.prototype.withoutWorkspace = function () {
      withoutWorkspace.call(this);
      done();
    };
  });
  await import(`../src/main/main.ts?run=${String(runs)}`);
  await started;
  const invoke = async (channel: string, arg?: unknown) => handlers.get(channel)?.({ senderFrame: frame, sender: { mainFrame: frame } }, arg);
  const app = electron.app as EventEmitter;
  t.after(async () => {
    const quit = new Promise<void>((resolve) => (os.quit = resolve));
    app.emit('before-quit', { preventDefault: () => undefined });
    await quit;
    app.emit('will-quit');
    app.removeAllListeners();
  });
  return { dir, userData, home, invoke, commands, PluginsService };
}

test('отказ от смены воркспейса не меняет «Недавние»', async (t) => {
  const app = await launch(t, (dir) => [workspace(dir, 'A.cyws')]);
  const before = recentOf(app.userData);
  assert.deepEqual(before, [join(app.dir, 'A.cyws')]);
  os.pick = workspace(app.dir, 'B.cyws');
  Object.defineProperty(app.PluginsService.prototype, 'livePty', { configurable: true, get: () => 1 });
  await app.invoke('workspace:open');
  assert.deepEqual(os.boxes, ['Открыть B.cyws?']);
  assert.deepEqual(os.relaunched, []);
  assert.deepEqual(recentOf(app.userData), before);
});

for (const channel of ['workspace:open', 'workspace:open-new'])
  test(`воркспейс прежнего Cyborg не открывается: ${channel}`, async (t) => {
    const app = await launch(t, (dir) => [workspace(dir, 'A.cyws')]);
    const before = recentOf(app.userData);
    const text = JSON.stringify({ projects: [], lastProjectId: null });
    os.pick = join(app.dir, 'old.cyws');
    writeFileSync(os.pick, text);
    await assert.rejects(app.invoke(channel), /воркспейс прежнего Cyborg/);
    assert.deepEqual(os.relaunched, []);
    assert.deepEqual(recentOf(app.userData), before);
    assert.equal(readFileSync(os.pick, 'utf8'), text);
  });

test('согласие на смену воркспейса перезапускает приложение с ним', async (t) => {
  const app = await launch(t, (dir) => [workspace(dir, 'A.cyws')]);
  Object.defineProperty(app.PluginsService.prototype, 'livePty', { configurable: true, get: () => 0 });
  os.pick = workspace(app.dir, 'B.cyws');
  await app.invoke('workspace:open');
  assert.equal(os.relaunched[0]?.at(-1), `--workspace=${os.pick}`);
});

type Form = { home: string; firstRun: boolean };

test('первый запуск (FR-1030): файл сам не создаётся, окно один раз предлагает создание; созданный открывается этим окном', async (t) => {
  const app = await launch(t);
  assert.equal(existsSync(join(app.home, 'workspace.cyws')), false);
  assert.equal(existsSync(join(app.userData, 'workspace.cyborg.json')), false);
  const form = (await app.invoke('workspace:form')) as Form;
  assert.deepEqual([form.home, form.firstRun], [app.home, true]);
  assert.equal(((await app.invoke('workspace:form')) as Form).firstRun, false);
  assert.deepEqual(app.commands, []);

  const file = join(app.home, 'team.cyws');
  assert.deepEqual(await app.invoke('workspace:create', { name: 'team', file }), {});
  assert.equal(os.relaunched[0]?.at(-1), `--workspace=${file}`);
  assert.equal(readFileSync(file, 'utf8'), '{}\n');
  assert.equal(JSON.parse(readFileSync(join(app.userData, 'new-workspace.json'), 'utf8')).file, file);
});

test('созданный воркспейс один раз открывает форму первого проекта', async (t) => {
  let marked = '';
  const app = await launch(t, (dir) => [workspace(dir, 'A.cyws')], (userData, dir) => {
    marked = join(userData, 'new-workspace.json');
    writeFileSync(marked, JSON.stringify({ file: join(dir, 'A.cyws') }));
  });
  assert.deepEqual(app.commands, ['projects.new']);
  assert.equal(existsSync(marked), false);
});

test('создание поверх открытого воркспейса - новым окном; существующий файл не перезаписывается и открывается только предложенный', async (t) => {
  const app = await launch(t, (dir) => [workspace(dir, 'A.cyws')]);
  assert.deepEqual(app.commands, []);
  const execPath = process.execPath;
  Object.defineProperty(process, 'execPath', { configurable: true, writable: true, value: '/usr/bin/true' });
  t.after(() => void (process.execPath = execPath));

  const file = join(app.dir, 'B.cyws');
  assert.deepEqual(await app.invoke('workspace:create', { name: 'B', file }), {});
  assert.equal(existsSync(file), true);
  assert.deepEqual(os.relaunched, [], 'это окно не перезапускается');
  assert.deepEqual(os.boxes, []);

  const old = JSON.stringify({ projects: [], lastProjectId: null });
  const foreign = join(app.dir, 'old.cyws');
  writeFileSync(foreign, old);
  await assert.rejects(app.invoke('workspace:open-offered', foreign), /только предложенный/, 'путь, о котором не спрашивали');
  assert.deepEqual(await app.invoke('workspace:create', { name: 'old', file: foreign }), { exists: true });
  await assert.rejects(app.invoke('workspace:open-offered', join(app.dir, 'A.cyws')), /только предложенный/);
  await assert.rejects(app.invoke('workspace:open-offered', foreign), /воркспейс прежнего Cyborg/);
  assert.equal(readFileSync(foreign, 'utf8'), old);

  const existing = workspace(app.dir, 'C.cyws');
  assert.deepEqual(await app.invoke('workspace:create', { name: 'C', file: existing }), { exists: true });
  await app.invoke('workspace:open-offered', existing);
  assert.deepEqual(os.relaunched, []);
  assert.deepEqual(await app.invoke('workspace:create', { name: 'x', file: 'x.cyws' }), { error: 'Нужен полный путь' });
});

test('выбор файла воркспейса запоминает папку и начинается с неё', async (t) => {
  const app = await launch(t, (dir) => [workspace(dir, 'A.cyws')]);
  Object.defineProperty(app.PluginsService.prototype, 'livePty', { configurable: true, get: () => 0 });
  const asked: (string | undefined)[] = [];
  const dialog = electron.dialog as { showOpenDialog: (...args: unknown[]) => Promise<unknown> };
  const plain = dialog.showOpenDialog;
  dialog.showOpenDialog = (...args) => {
    asked.push((args.at(-1) as { defaultPath?: string }).defaultPath);
    return Promise.resolve({ canceled: false, filePaths: [os.pick] });
  };
  t.after(() => void (dialog.showOpenDialog = plain));
  const other = join(app.dir, 'other');
  mkdirSync(other);
  os.pick = workspace(other, 'B.cyws');
  await app.invoke('workspace:open');
  await app.invoke('workspace:open');
  assert.deepEqual(asked, [app.dir, other]);
});

for (const name of ['A.cyws', 'A.cyborg.json'])
  test(`заголовок окна называет воркспейс без расширения: ${name}`, async (t) => {
    await launch(t, (dir) => [workspace(dir, name)]);
    assert.equal(os.title, 'A - Cyborg Harness v.0.0.0');
    assert.deepEqual(os.about, { applicationName: 'Cyborg Harness', applicationVersion: '0.0.0' });
  });

test('относительный --workspace считается от каталога вызова скрипта cyborg (CYBORG_CWD)', async (t) => {
  const callerDir = join(root, 'caller');
  mkdirSync(callerDir);
  const file = workspace(callerDir, 'rel.cyws');
  process.env.CYBORG_CWD = callerDir;
  process.argv.push('--workspace=rel.cyws');
  t.after(() => {
    delete process.env.CYBORG_CWD;
    process.argv.pop();
  });
  const app = await launch(t);
  assert.deepEqual(recentOf(app.userData), [file]);
});

test('текущий файл - ничего не делается', async (t) => {
  const app = await launch(t, (dir) => [workspace(dir, 'A.cyws')]);
  const before = recentOf(app.userData);
  os.pick = join(app.dir, 'A.cyws');
  Object.defineProperty(app.PluginsService.prototype, 'livePty', { configurable: true, get: () => 1 });
  await app.invoke('workspace:open');
  assert.deepEqual(os.boxes, []);
  assert.deepEqual(os.relaunched, []);
  assert.deepEqual(recentOf(app.userData), before);
});

test('--workspace пробелом открывает файл, и смена воркспейса не оставляет прежний путь в аргументах', async (t) => {
  const argv = [...process.argv];
  t.after(() => void process.argv.splice(0, process.argv.length, ...argv));
  const dir = join(root, 'spaced');
  mkdirSync(dir);
  const first = workspace(dir, 'first.cyws');
  process.argv.push('--workspace', first);
  const app = await launch(t);
  assert.deepEqual(recentOf(app.userData), [first]);
  Object.defineProperty(app.PluginsService.prototype, 'livePty', { configurable: true, get: () => 0 });
  os.pick = workspace(dir, 'second.cyws');
  await app.invoke('workspace:open');
  const args = os.relaunched[0] ?? [];
  assert.equal(args.at(-1), `--workspace=${os.pick}`);
  assert.ok(!args.includes('--workspace') && !args.includes(first), args.join(' '));
});

test('--workspace без значения: окно ошибки и выход, плагины не запускаются', async (t) => {
  const argv = [...process.argv];
  t.after(() => void process.argv.splice(0, process.argv.length, ...argv));
  process.argv.push('--workspace');
  const userData = join(root, 'no-value');
  mkdirSync(userData);
  Object.assign(os, { userData, boxes: [], exited: [] });
  shared.__dirname = userData;
  const tag: string = 'no-value';
  await import(`../src/main/main.ts?run=${tag}`);
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(os.boxes, ['Cyborg Harness: --workspace без пути к файлу']);
  assert.deepEqual(os.exited, [2]);
  (electron.app as EventEmitter).removeAllListeners();
});

test('пропавший файл из «Недавних»: причина названа до вопроса, файл уходит из списка', async (t) => {
  const app = await launch(t, (dir) => [workspace(dir, 'A.cyws'), workspace(dir, 'gone.cyws')]);
  const gone = join(app.dir, 'gone.cyws');
  rmSync(gone);
  Object.defineProperty(app.PluginsService.prototype, 'livePty', { configurable: true, get: () => 1 });
  await assert.rejects(app.invoke('workspace:open', gone), /Файла воркспейса больше нет: .*gone\.cyws/);
  assert.deepEqual(os.boxes, []);
  assert.deepEqual(os.relaunched, []);
  assert.deepEqual(recentOf(app.userData), [join(app.dir, 'A.cyws')]);
});

for (const packaged of [false, true])
  test(`значок Dock из сборки ставит только запуск из исходников (упакованное: ${String(packaged)})`, async (t) => {
    const electronApp = electron.app as { isPackaged: boolean };
    electronApp.isPackaged = packaged;
    t.after(() => void (electronApp.isPackaged = false));
    os.dockIcons.length = 0;
    const app = await launch(t);
    assert.deepEqual(os.dockIcons, packaged ? [] : [join(app.dir, 'dist', 'icon.png')]);
  });

for (const [name, answer, expected] of [
  ['число сессий называет плагин sessions', () => Promise.resolve({ value: [{}, {}] }), 'Работающих сессий: 2. Других процессов плагинов: 1. Они будут завершены.'],
  ['плагин sessions отказал - названы процессы', () => Promise.resolve({ error: 'нет команды' }), 'Работающих процессов плагинов: 3. Они будут завершены.'],
] as const)
  test(`вопрос о закрытии окна: ${name}`, async (t) => {
    const app = await launch(t, (dir) => [workspace(dir, 'A.cyws')]);
    const real = app.PluginsService.prototype.snapshot;
    t.mock.method(app.PluginsService.prototype, 'snapshot', function (this: InstanceType<typeof app.PluginsService>) {
      return { ...real.call(this), plugins: [{ id: 'sessions', state: 'active' }] };
    });
    t.mock.method(app.PluginsService.prototype, 'run', answer);
    Object.defineProperty(app.PluginsService.prototype, 'livePty', { configurable: true, get: () => 3 });
    os.details.length = 0;
    let stopped = false;
    FakeWindow.last?.emit('close', { preventDefault: () => (stopped = true) });
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(stopped, true);
    assert.deepEqual(os.boxes, ['Закрыть Cyborg Harness?']);
    assert.deepEqual(os.details, [expected]);
  });

/** Пункт меню по пути подписей. */
function menuItem(...labels: string[]): FakeItem | undefined {
  let items: readonly FakeItem[] = os.menu;
  let found: FakeItem | undefined;
  for (const label of labels) {
    found = items.find((item) => item.label === label);
    const sub = found?.submenu as { items?: readonly FakeItem[] } | readonly FakeItem[] | undefined;
    items = (sub && 'items' in sub ? sub.items : (sub as readonly FakeItem[] | undefined)) ?? [];
  }
  return found;
}

test('меню пересобирается при фокусе окна: видны «Недавние», записанные соседним процессом', async (t) => {
  const app = await launch(t, (dir) => [workspace(dir, 'A.cyws')]);
  const other = workspace(app.dir, 'other.cyws');
  writeFileSync(join(app.userData, 'recent.json'), JSON.stringify({ recent: [other] }));
  assert.equal(menuItem('Воркспейс', 'Недавние', other), undefined);
  (electron.app as EventEmitter).emit('browser-window-focus');
  assert.ok(menuItem('Воркспейс', 'Недавние', other));
});

test('«Открыть каталог настроек» открывает userData', async (t) => {
  const app = await launch(t, (dir) => [workspace(dir, 'A.cyws')]);
  os.opened.length = 0;
  menuItem('Вид', 'Открыть каталог настроек')?.click?.();
  assert.deepEqual(os.opened, [app.userData]);
});

test('приложение, запущенное из сессии агента, не передаёт её метки дальше', async (t) => {
  process.env.CLAUDECODE = '1';
  await launch(t);
  assert.equal(process.env.CLAUDECODE, undefined);
});
