// Cyborg на ядре Cyborg Harness: одно окно над поставкой плагинов. Всё, что связывает ядро с Electron, - в
// @cyborg-harness/electron; здесь настройка приложения: имя, воркспейс, поставка, окно, меню.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { app, BrowserWindow, dialog, Menu, powerMonitor, session, shell } from 'electron';
import { PRIVATE_FILE_MODE, RecentWorkspaces, withFileLock, writeFileAtomic } from '@cyborg-harness/core';
import {
  baseAccelerators,
  bindWindow,
  electronOs,
  fileDiagnostics,
  guardMicrophone,
  guardNavigation,
  isolateSession,
  PluginsService,
  quitAfterPlugins,
  registerViewChannels,
  registerViewScheme,
  registerWindowChannels,
  resolveViewRequest,
  restarts,
  serveViews,
  showWindow,
  TRACE_ARGS_FLAG,
  USER_PLUGINS_FLAG,
  utilityHosts,
  utilityPtyHost,
  watchPower,
  watchTheme,
  windowChannel,
  windowEvents,
  workspaceInfo,
  workspaceInstance,
  workspaceNeighbors,
} from '@cyborg-harness/electron';
import { liveDetail } from './close-question.ts';
import { planEnabled } from './enabled.ts';
import { describeMenu, menuTemplate, type MenuActions, type PluginMenuEntry } from './menu.ts';
import { dropParentSession } from './parent-session.ts';
import { mergePath, readShellPath } from './shell-path.ts';
import { createWorkspaceFile, foreignWorkspaceProblem, markNewWorkspace, OPEN_FILTERS, OpenableWorkspaces, readOpenDir, readWorkspaceArg, rememberOpenDir, startupWorkspace, takeNewWorkspace, workspaceName } from './workspace-files.ts';

// Своё имя, а значит и своя папка данных: приложение в корне репозитория зовётся `cyborg`, и на macOS без учёта регистра имя «Cyborg» легло бы в его папку.
const APP_NAME = 'Cyborg Harness';
app.setName(APP_NAME);
registerViewScheme();
// До первого дочернего процесса: окружение приложения наследуют хосты плагинов и терминалы.
dropParentSession(process.env);

const log = (line: string): void => console.error(line);
const userData = app.getPath('userData');

// Закрытая труба stdout или stderr (запуск из терминала, который уже ушёл) - не повод падать.
for (const stream of [process.stdout, process.stderr]) {
  stream.on('error', (error: NodeJS.ErrnoException) => {
    if (error.code !== 'EPIPE') throw error;
  });
}

let reporting = false;
function reportError(kind: string, error: unknown): void {
  const text = error instanceof Error ? (error.stack ?? error.message) : String(error);
  const file = path.join(userData, 'logs', 'main-errors.log');
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.appendFileSync(file, `${new Date().toISOString()} ${kind}: ${text}\n`, { mode: PRIVATE_FILE_MODE });
  } catch (failed) {
    log(`[app] журнал ошибок не записан: ${String(failed)}`);
  }
  log(`[app] ${kind}: ${text}`);
  if (reporting) return;
  reporting = true;
  void app
    .whenReady()
    .then(() => dialog.showMessageBox({ type: 'error', message: `Ошибка главного процесса (${kind})`, detail: `${text}\n\nЖурнал: ${file}` }))
    .finally(() => (reporting = false));
}
process.on('uncaughtException', (error) => reportError('uncaughtException', error));
process.on('unhandledRejection', (reason) => reportError('unhandledRejection', reason));

const recentFile = path.join(userData, 'recent.json');
const recent = new RecentWorkspaces(recentFile);
const openable = new OpenableWorkspaces(recentFile);
// Относительный `--workspace` - от каталога вызова: скрипт `cyborg` переходит в каталог приложения и передаёт его в CYBORG_CWD.
const workspaceArg = readWorkspaceArg(process.argv, process.env.CYBORG_CWD || process.cwd());
process.argv.splice(0, process.argv.length, ...workspaceArg.argv);
const noWorkspace = process.argv.includes('--no-workspace');
const workspaceFile = noWorkspace || workspaceArg.error !== undefined ? undefined : (workspaceArg.file ?? startupWorkspace(recent.list(), userData, os.homedir()));
/** Открывать нечего: окно один раз само показывает создание воркспейса (FR-1030). */
let firstRun = !noWorkspace && workspaceFile === undefined;
const safeMode = process.argv.includes('--safe-mode');
const userPlugins = process.argv.includes(USER_PLUGINS_FLAG);
const traceArgs = process.argv.includes(TRACE_ARGS_FLAG);

let win: BrowserWindow | undefined;

isolateSession(userData, workspaceFile);

const events = windowEvents(() => win);
// Версия сборки - в заголовке окна и в «О программе» (FR-10005, FR-10014). Ядро собирает заголовок «воркспейс - проект - приложение».
const titledName = `${APP_NAME} v.${app.getVersion()}`;
app.setAboutPanelOptions({ applicationName: APP_NAME, applicationVersion: app.getVersion() });
const plugins = new PluginsService(events);
const claimInstance = () => workspaceInstance(
  userData,
  workspaceFile,
  { safeMode, userPlugins },
  () => showWindow(win),
  (error) => log(`[app] контроль экземпляров недоступен: ${error.message}`),
  () => plugins.working(),
);

registerWindowChannels({ plugins, window: () => win });
// Вид называет перетаскиваемый файл или каталог полным путём, права на него ядро проверяет по `fs.read` плагина. Этот каталог -
// корень только для относительных путей; виды поставки их не называют, поэтому он пуст.
const dragRoot = path.join(userData, 'drag-root');
registerViewChannels({ plugins, dragRoot: () => dragRoot });

const control = restarts({ plugins, window: () => win, recent: openable, workspaceFile, safeMode });
windowChannel('workspace:open', (file) => openWorkspace(file));
windowChannel('workspace:open-new', (file) => openWorkspaceInNewWindow(file));
windowChannel('workspace:form', () => {
  const form = { home: os.homedir(), sep: path.sep, firstRun };
  firstRun = false;
  return form;
});
windowChannel('workspace:pick-dir', (dir) => pickWorkspaceDir(dir));
windowChannel('workspace:create', (request) => createWorkspace(request));
windowChannel('workspace:open-offered', (file) => openOffered(file));
windowChannel('app:safe-mode', (on) => control.switchSafeMode(on));

/** «Папка…» окна создания воркспейса. */
async function pickWorkspaceDir(defaultPath: unknown): Promise<string | null> {
  if (!win) return null;
  const picked = await dialog.showOpenDialog(win, {
    title: 'Папка файла воркспейса',
    buttonLabel: 'Выбрать',
    properties: ['openDirectory', 'createDirectory'],
    ...(typeof defaultPath === 'string' && { defaultPath }),
  });
  return picked.canceled ? null : (picked.filePaths[0] ?? null);
}

/** Путь, о котором главный процесс сам ответил «существует»: любой другой путь от окна открыть им нельзя. */
let offered: string | undefined;

/**
 * Новый файл воркспейса и переход в него: без открытого воркспейса - этим окном, с ним - новым процессом. Открывший
 * процесс предлагает первый проект формой плагина `projects`: выбор репозиториев в ней и даёт плагинам доступ к ним.
 */
async function createWorkspace(request: unknown): Promise<{ error?: string; exists?: boolean }> {
  offered = undefined;
  const created = createWorkspaceFile(request);
  if ('error' in created) return created;
  if ('exists' in created) {
    offered = created.exists;
    return { exists: true };
  }
  const file = openable.pick(created.file);
  markNewWorkspace(userData, file);
  await (workspaceFile === undefined ? control.openWorkspace(file) : control.openWorkspaceInNewWindow(file));
  return {};
}

async function openOffered(file: unknown): Promise<void> {
  if (offered === undefined || file !== offered) throw new Error('Открыть можно только предложенный файл');
  refuseForeign(offered);
  const chosen = openable.pick(offered);
  await (workspaceFile === undefined ? control.openWorkspace(chosen) : control.openWorkspaceInNewWindow(chosen));
}

function refuseForeign(file: string): void {
  const problem = foreignWorkspaceProblem(file);
  if (problem !== undefined) throw new Error(problem);
}

/**
 * Воркспейс из «Недавних» (`arg` - путь) или из окна выбора. Окно своё: у ядра фильтр только `.json`
 * (`restarts` в @cyborg-harness/electron), и файл `.cyws` в нём не выбрать.
 */
async function chosenWorkspace(arg: unknown): Promise<unknown> {
  if (typeof arg === 'string') {
    // Пропавший файл из «Недавних» называется и уходит из списка, а не отвергается словами ядра о чужом пути.
    if (!fs.existsSync(arg)) {
      recent.remove(arg);
      applyMenu();
      throw new Error(`Файла воркспейса больше нет: ${arg}`);
    }
    refuseForeign(arg);
  }
  if (arg !== undefined) return arg;
  const defaultPath = readOpenDir(userData, recent.list());
  const options = { title: 'Открыть воркспейс', filters: OPEN_FILTERS, properties: ['openFile' as const], ...(defaultPath !== undefined && { defaultPath }) };
  const picked = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options);
  const file = picked.canceled ? undefined : picked.filePaths[0];
  if (file === undefined) return undefined;
  rememberOpenDir(userData, file);
  refuseForeign(file);
  return openable.pick(file);
}

async function openWorkspace(arg: unknown): Promise<void> {
  const file = await chosenWorkspace(arg);
  if (file !== undefined) await control.openWorkspace(file);
}

async function openWorkspaceInNewWindow(arg: unknown): Promise<void> {
  const file = await chosenWorkspace(arg);
  if (file !== undefined) await control.openWorkspaceInNewWindow(file);
}

/** Идущие сессии по словам плагина `sessions`. Плагина нет, он не отвечает секунду или отказал - 0: вопрос назовёт процессы. */
async function runningSessions(): Promise<number> {
  if (!plugins.snapshot().plugins.some((p) => p.id === 'sessions' && p.state === 'active')) return 0;
  const reply = await Promise.race([plugins.run('sessions.running'), sleep(1000, undefined, { ref: false })]);
  return Array.isArray(reply?.value) ? reply.value.length : 0;
}

/** Работающие сессии и несохранённая правка: закрытие окна и пункт «Выход» сначала спрашивают. */
function confirmClose(): Promise<boolean> {
  const question = `Закрыть ${APP_NAME}?`;
  return plugins.loss.confirm({ action: 'Закрыть', question, livePty: true }, async (prompt) => {
    const detail = prompt.message === question ? liveDetail({ sessions: await runningSessions(), processes: plugins.livePty }) : prompt.detail;
    const options = { type: 'question' as const, buttons: [prompt.action, 'Отмена'], defaultId: 1, cancelId: 1, message: prompt.message, detail };
    const answer = win ? await dialog.showMessageBox(win, options) : await dialog.showMessageBox(options);
    return answer.response === 0;
  });
}

const run = (what: string, work: Promise<unknown>) => void work.catch((error: unknown) => dialog.showErrorBox(what, error instanceof Error ? error.message : String(error)));

const actions: MenuActions<PluginMenuEntry> = {
  create: () => win?.webContents.send('window:command', 'app.create-workspace'),
  open: () => run('Открыть воркспейс', openWorkspace(undefined)),
  openInNewWindow: () => run('Открыть в новом окне', openWorkspaceInNewWindow(undefined)),
  openRecent: (file) => run('Открыть воркспейс', openWorkspace(file)),
  quit: () =>
    void (plugins.livePty > 0 ? confirmClose() : Promise.resolve(true)).then((agreed) => {
      if (agreed) app.quit();
    }),
  toggleSafeMode: () => run('Безопасный режим', control.switchSafeMode(!safeMode)),
  showPlugins: () => win?.webContents.send('window:command', 'app.plugins'),
  openSettingsDir: () =>
    run('Открыть каталог настроек', shell.openPath(userData).then((failed) => {
      if (failed) throw new Error(failed);
    })),
  openUrl: (url) => run('Открыть ссылку', shell.openExternal(url)),
  run: (entry) => void plugins.runMenuItem(entry.pluginId, entry.id),
};

const templateOf = (entries: readonly PluginMenuEntry[]) => menuTemplate({ platform: process.platform, appName: APP_NAME, home: os.homedir(), recent: recent.list(), safeMode, entries }, actions);

let shownMenu = '';
function applyMenu(): void {
  const entries = plugins.menus();
  const key = JSON.stringify([entries, recent.list()]);
  if (key === shownMenu) return;
  shownMenu = key;
  const template = templateOf(entries);
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
  log(`[app] меню: ${describeMenu(template)}`);
}

function createWindow(): void {
  win = new BrowserWindow({
    width: 1280,
    height: 860,
    minWidth: 900,
    minHeight: 560,
    title: titledName,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true, nodeIntegrationInSubFrames: true },
  });
  // Заголовок собирает ядро; `<title>` страницы его бы затёр.
  win.on('page-title-updated', (event) => event.preventDefault());
  const page = path.join(__dirname, 'renderer', 'index.html');
  guardNavigation(win.webContents, pathToFileURL(page).href, (pluginId, url) => plugins.viewDenied(pluginId, url), plugins);
  // Раньше bindWindow: его вопрос про правку не должен опередить вопрос про процессы. Выход, уже начатый ОС или сигналом,
  // сначала выгружает плагины (quitAfterPlugins), и к закрытию окна живых процессов нет.
  win.on('close', (event) => {
    if (plugins.livePty === 0 || plugins.loss.agreed) return;
    event.preventDefault();
    const closing = win;
    void confirmClose().then((agreed) => {
      if (agreed && closing && !closing.isDestroyed()) closing.close();
    });
  });
  bindWindow(win, plugins);
  void win.loadFile(page);
  win.on('closed', () => (win = undefined));
}

quitAfterPlugins(plugins, 3000, () => win);
app.on('window-all-closed', () => app.quit());

/** Включает плагины поставки, которых этому userData ещё не предлагали (`planEnabled`). */
function enableDelivery(delivery: readonly string[]): void {
  const config = path.join(userData, 'cyborg.json');
  const offeredFile = path.join(userData, 'delivery-offered.json');
  const read = (file: string): unknown => (fs.existsSync(file) ? (JSON.parse(fs.readFileSync(file, 'utf8')) as unknown) : undefined);
  // Под замком: два окна на пустом userData не должны прочесть полфайла.
  withFileLock(config, () => {
    let current: unknown;
    let offered: unknown;
    try {
      current = read(config);
      offered = read(offeredFile);
    } catch (error) {
      log(`[app] список плагинов не дополнен: ${error instanceof Error ? error.message : String(error)}`);
      return;
    }
    const plan = planEnabled(current, Array.isArray(offered) ? (offered as string[]) : [], delivery);
    if (plan.config) writeFileAtomic(config, `${JSON.stringify(plan.config, null, 2)}\n`, { mode: PRIVATE_FILE_MODE });
    writeFileAtomic(offeredFile, `${JSON.stringify(plan.offered)}\n`, { mode: PRIVATE_FILE_MODE });
  });
}

async function takeShellPath(): Promise<void> {
  const found = await readShellPath(process.env.SHELL || '/bin/sh');
  if (found === undefined) {
    log('[app] PATH: оболочка не ответила, остаётся PATH процесса');
    return;
  }
  const before = new Set((process.env.PATH ?? '').split(':'));
  process.env.PATH = mergePath(process.env.PATH ?? '', found);
  log(`[app] PATH: из оболочки добавлено ${String(process.env.PATH.split(':').filter((dir) => !before.has(dir)).length)}`);
}

async function start(): Promise<void> {
  const foreign = workspaceFile === undefined ? undefined : foreignWorkspaceProblem(workspaceFile);
  if (foreign !== undefined) {
    dialog.showErrorBox(APP_NAME, foreign);
    app.exit(2);
    return;
  }
  // Из исходников на macOS в Dock иначе значок самого Electron (FR-5004).
  if (!app.isPackaged) app.dock?.setIcon(path.join(__dirname, 'icon.png'));
  guardMicrophone(session.defaultSession, plugins.microphone, plugins);
  serveViews((url) => resolveViewRequest(url, (id) => plugins.uiOf(id), (id) => plugins.wake(id)), path.join(__dirname, 'renderer', 'shell'));
  watchTheme(() => win);
  fs.mkdirSync(dragRoot, { recursive: true });
  createWindow();
  plugins.watch(applyMenu);
  applyMenu();
  // «Недавние» пополняют и соседние процессы, а снимок плагинов от этого не меняется: меню пересобирается при фокусе.
  app.on('browser-window-focus', applyMenu);
  watchPower(plugins);
  plugins.setWorkspace(workspaceInfo(workspaceFile, recent));
  if (workspaceFile === undefined) {
    plugins.withoutWorkspace();
    return;
  }
  // Из исходников PATH уже тот, что в терминале.
  if (app.isPackaged) await takeShellPath();
  const bundle = JSON.parse(fs.readFileSync(path.join(__dirname, 'bundle.json'), 'utf8')) as { id: string; version: string; enabled: string[] };
  enableDelivery(bundle.enabled);
  const builtinDir = path.join(__dirname, 'delivery');
  log(`[app] поставка: бандл ${bundle.id} ${bundle.version}, ${builtinDir}`);
  const version = `${APP_NAME} ${app.getVersion()}`;
  const hosts = utilityHosts(path.join(__dirname, 'plugin-host.mjs'));
  await plugins.start({
    userData,
    workspace: workspaceFile,
    appName: titledName,
    workspaceName,
    diagnostics: fileDiagnostics(userData, workspaceFile, { app: version, onProblem: (text) => log(`[diagnostics] ${text}`) }),
    versions: { app: version },
    safeMode,
    userPlugins,
    traceArgs,
    menuKeys: baseAccelerators(templateOf([])),
    neighbors: workspaceNeighbors(userData, workspaceFile),
    builtinDir,
    builtinMode: 'delivery',
    spawnHost: hosts.spawn,
    pidOf: hosts.pidOf,
    idleSeconds: () => powerMonitor.getSystemIdleTime(),
    windowFocused: () => win?.isFocused() ?? true,
    // Корни проектов добавляет плагин проектов (право security.roots): своих у приложения нет.
    os: electronOs({ userData, roots: () => [], protectedPaths: [workspaceFile, `${workspaceFile}.lock`], workspaceFile, raiseWindow: () => showWindow(win), ptyHost: utilityPtyHost(path.join(__dirname, 'pty-host.js')).spawn }),
    log,
  });
  // В «Недавние» попадает только открывшийся воркспейс.
  if (plugins.snapshot().phase !== 'ready') return;
  recent.add(workspaceFile);
  plugins.setWorkspace(workspaceInfo(workspaceFile, recent));
  // Команда ждёт закрытия формы: ответ не ждём.
  if (takeNewWorkspace(userData, workspaceFile)) void plugins.run('projects.new');
}

/** Отказ запуска: окно с причиной и выход. */
const refuseStart = (reason: string, code: number) =>
  void app.whenReady().then(() => {
    dialog.showErrorBox(APP_NAME, reason);
    app.exit(code);
  });

if (workspaceArg.error !== undefined) refuseStart(workspaceArg.error, 2);
else
  void claimInstance().then((kind) => {
    if (kind === 'owner') void app.whenReady().then(start);
    else if (kind === 'handed') app.exit(0);
    else refuseStart('Воркспейс уже открыт другим процессом, но тот не отвечает. Закройте его и запустите приложение снова.', 3);
  });
