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

const os = { userData: '', pick: '', boxes: [] as string[], relaunched: [] as string[][], title: '', quit: (): void => undefined };
const handlers = new Map<string, Handler>();
const frame = { url: 'file:///index.html' };

class FakeWindow extends EventEmitter {
  static getAllWindows = () => [];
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
  readonly submenu?: readonly FakeItem[];
}
const buildFromTemplate = (template: readonly FakeItem[]): object => ({ items: template.map((item) => ({ ...item, submenu: item.submenu && buildFromTemplate(item.submenu) })) });
const emitter = (extra: object = {}) => Object.assign(new EventEmitter(), extra);
const electron: Record<string, unknown> = {
  app: emitter({
    isPackaged: false,
    setName: () => undefined,
    setPath: () => undefined,
    getPath: () => os.userData,
    getVersion: () => '0.0.0',
    whenReady: () => Promise.resolve(),
    relaunch: ({ args }: { args: string[] }) => void os.relaunched.push(args),
    quit: () => os.quit(),
    exit: () => undefined,
  }),
  BrowserWindow: FakeWindow,
  dialog: {
    showOpenDialog: () => Promise.resolve({ canceled: false, filePaths: [os.pick] }),
    showSaveDialog: () => Promise.resolve({ canceled: false, filePath: os.pick }),
    showMessageBox: (...args: unknown[]) => {
      const { message, cancelId } = args.at(-1) as { message: string; cancelId: number };
      os.boxes.push(message);
      return Promise.resolve({ response: cancelId });
    },
    showErrorBox: (title: string, text: string) => void os.boxes.push(`${title}: ${text}`),
  },
  ipcMain: { handle: (channel: string, handler: Handler) => void handlers.set(channel, handler), on: () => undefined },
  Menu: { buildFromTemplate, setApplicationMenu: () => undefined },
  nativeTheme: emitter({ shouldUseDarkColors: false }),
  powerMonitor: emitter({ getSystemIdleTime: () => 0 }),
  protocol: { registerSchemesAsPrivileged: () => undefined, handle: () => undefined },
  session: { defaultSession: { setPermissionRequestHandler: () => undefined, setPermissionCheckHandler: () => undefined } },
  safeStorage: { isEncryptionAvailable: () => false },
  Notification: Object.assign(class extends EventEmitter {}, { isSupported: () => false }),
  clipboard: {},
  shell: {},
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
async function launch(t: TestContext, recent?: (dir: string) => readonly string[]) {
  const dir = join(root, String(++runs));
  const userData = join(dir, 'data');
  const home = join(dir, 'home');
  for (const made of [userData, home, join(dir, 'run'), join(dir, 'dist', 'delivery')]) mkdirSync(made, { recursive: true });
  writeFileSync(join(dir, 'dist', 'bundle.json'), JSON.stringify({ id: 'empty', version: '0.0.0', enabled: [] }));
  if (recent) writeFileSync(join(userData, 'recent.json'), JSON.stringify({ recent: recent(dir) }));
  Object.assign(os, { userData, pick: '', boxes: [], relaunched: [], title: '' });
  Object.assign(process.env, { HOME: home, XDG_RUNTIME_DIR: join(dir, 'run') });
  // main.ts собирается в cjs, в ESM-прогоне `__dirname` даёт тест.
  shared.__dirname = join(dir, 'dist');
  const { PluginsService } = await import('@cyborg-harness/electron');
  const started = new Promise<void>((resolve) => {
    const start = PluginsService.prototype.start;
    PluginsService.prototype.start = async function (...args) {
      PluginsService.prototype.start = start;
      await start.apply(this, args);
      setTimeout(resolve, 0);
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
  return { dir, userData, home, invoke, PluginsService };
}

for (const channel of ['workspace:open', 'workspace:create'])
  test(`отказ от смены воркспейса не меняет «Недавние»: ${channel}`, async (t) => {
    const app = await launch(t, (dir) => [workspace(dir, 'A.cyws')]);
    const before = recentOf(app.userData);
    assert.deepEqual(before, [join(app.dir, 'A.cyws')]);
    os.pick = workspace(app.dir, 'B.cyws');
    Object.defineProperty(app.PluginsService.prototype, 'livePty', { configurable: true, get: () => 1 });
    await app.invoke(channel);
    assert.deepEqual(os.boxes, ['Открыть B.cyws?']);
    assert.deepEqual(os.relaunched, []);
    assert.deepEqual(recentOf(app.userData), before);
  });

for (const channel of ['workspace:open', 'workspace:open-new', 'workspace:create'])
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

test('первый запуск создаёт воркспейс .cyws в домашнем каталоге', async (t) => {
  const app = await launch(t);
  assert.equal(existsSync(join(app.userData, 'workspace.cyborg.json')), false, 'создан прежний workspace.cyborg.json в userData');
  assert.equal(existsSync(join(app.home, 'workspace.cyws')), true);
});

for (const name of ['A.cyws', 'A.cyborg.json'])
  test(`заголовок окна называет воркспейс без расширения: ${name}`, async (t) => {
    await launch(t, (dir) => [workspace(dir, name)]);
    assert.equal(os.title, 'A - Cyborg Harness');
  });
