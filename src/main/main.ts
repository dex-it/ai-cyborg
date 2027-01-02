import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { app, BrowserWindow, dialog, ipcMain, Menu, nativeTheme, net, Notification, powerMonitor, safeStorage, session, shell } from 'electron';
import { AllowedPaths, createPathHandlers } from './allowed-paths';
import { ButtonsService } from './buttons-service';
import { ActionApprovals } from './action-approvals';
import { windowJobs } from './action-jobs';
import { resolveActions } from './action-layers';
import { openMenu, type MenuItem } from './action-menu';
import { consentDialog, createActionRunner as createRunActions, type ConsentInfo, type RunRequest } from './action-run';
import { ActionStore } from './action-store';
import { actionTerminalPort } from './action-terminal';
import { SessionRefs, type ValueCtx, type ValuePorts } from './action-values';
import { bindJobsTeardown, confirmEnd } from './quit-confirm';
import { noteStartRefs, registerActionChannels, sessionRowRoots, startSession } from './action-ipc';
import { CommandStore } from './command-store';
import { ClaudeMdStore } from './claude-md';
import { PromptStore } from './prompt-store';
import { RunApprovals } from './run-approvals';
import { createRunHandlers, registerRunChannels, removeOrphanedEnvFiles, removeOwnEnvFiles, runChannel, runConfirm } from './run-file';
import { launcherFor } from './run-terminal';
import { childEnvNow, currentOverlay, envReady, loginShell, useManagedEnv, withLoginShell } from './child-env';
import { loginPath } from './env-eval';
import { ManagedEnv } from './managed-env';
import { openTarget } from './open-external';
import { openablePath, webUrl } from './open-path';
import { listDir, readTextFile, walkFiles, writeTextFile } from './files';
import { gitDiffSearch, gitGrep } from './git-search';
import { SearchRunner } from './search-run';
import { claudePaths, createClaudeRunner, loadExtensions, probeMcp } from './extensions';
import { createActionRunner } from './extensions-act';
import { createExtensionsHandlers } from './extensions-handlers';
import { UsageStore } from './extensions-usage';
import { fetchHub, HubStore } from './hubs';
import { BuiltinPlugins } from './builtin-plugins';
import type { SearchReply } from '../shared/search-pattern';
import { ChildSessions } from './child-sessions';
import { sessionTree } from './session-tree';
import { deleteHistory, historyExists, isSessionId, listHistory, resumeCwd, type HistoryEntry } from './history';
import { SessionFavorites } from './session-favorites';
import { suggestBranches } from './jira';
import { JiraService } from './jira-service';
import { gitBranch, gitBranches, gitFiles, gitHeadContent, gitOriginUrl, gitRemotes, gitRoot, gitStatus, gitSwitch } from './git';
import { appMenuTemplate, DOCS_URL, PROJECT_NEW_MENU_ID, PROJECT_PROPERTIES_MENU_ID, SEARCH_MENU_IDS, EXTENSIONS_MENU_IDS, type WorkspaceMenu } from './menu';
import { notificationKey, validateNotifyArgs } from './notify-args';
import { MrsService } from './mrs-service';
import { mrUrl, validateMrDetailsArgs, validateMrListArgs, validateSessionStart } from './mrs';
import { PassportService, systemClaudeAvailable } from './passport';
import { ProjectStore } from './projects';
import { MachineConfig } from './machine-config';
import { direnvCommand, prelaunchDialog, PrelaunchGate, PrelaunchStore, type PrelaunchAnswer } from './prelaunch';
import { SessionManager, sessionEnv } from './sessions';
import { resumeSession } from './session-resume';
import { McpServer, type McpBackend } from './mcp';
import { AskDesk } from './asks';
import { isSideId, SideQuestions } from './side-questions';
import { createSessionTools, Handoffs, type PassportToolsPort, type RemoteToolsPort, type SessionsPort } from './session-tools';
import { collectGitAuth, HOST_AGNOSTIC_TOKEN_ENV } from './remote/auth';
import { ClaudeTokenStore } from './remote/claude-token';
import { buildMirror, readMemory } from './remote/claude-config';
import { bundleOf } from './remote/install';
import { validateHumanRemoteCreate, validateRemoteCreate, validateRemoteFs } from './remote/remote-args';
import { validateSearchRequest } from './search-args';
import { RemoteSessions } from './remote/remote-sessions';
import { MicBridge } from './remote/mic-bridge';
import { systemSsh } from './remote/ssh';
import { isAlive } from './pid';
import type { Fetch } from './telegram/api';
import { TelegramService } from './telegram/service';
import { closeListeners, listenVoice } from './speech/listen';
import { Speech } from './speech/speech';
import { CYBORG_ID, checkSet, cyborgSettings } from './cyborg-session/launch';
import { CyborgService } from './cyborg-session/service';
import { cyborgTab } from '../shared/cyborg';
import type { SettingsSection } from '../shared/settings';
import { CyborgWindow, registerCyborgChannels } from './cyborg-session/window';
import { WorkSource } from './cyborg-session/work-source';
import { createTaskHandlers, TaskDetailsService } from './task-details';
import {
  createCliRunner,
  sessionProject,
  TrackerSettingsStore,
  TrackersService,
  saveProjectsState,
  validateRef,
} from './trackers';
import {
  argvCwd,
  canonicalWorkspace,
  createAndOpen,
  directoryProblem,
  isLegacyWorkspace,
  isRegularFile,
  launchArgs,
  isWorkspaceBusy,
  launchInstance,
  legacyFileOf,
  lockPathOf,
  openRecentWorkspace,
  openWorkspaceFile,
  parseWorkspaceArg,
  readOpenDir,
  readRecent,
  rememberOpenDir,
  releaseLock,
  replaceWorkspace,
  resolveStartup,
  sessionDirOf,
  touchRecent,
  tryLock,
  workspaceDisplayName,
  WORKSPACE_FILTERS,
  type OpenDeps,
  type OpenResult,
  type SpawnFn,
} from './workspaces';

let win: BrowserWindow | null = null;
let onSessionExit: ((id: number) => void) | null = null;
let onSessionEvent: ((channel: string, payload: unknown) => void) | null = null;
// Последний cwd сессии по хукам: полоса завершённой сессии работает в нём (цель п.7.9).
const lastCwd = new Map<number, string>();
const sessions = new SessionManager(app.getPath('userData'), (channel, payload) => {
  if (channel === 'session:exit') onSessionExit?.((payload as { id: number }).id);
  if (channel === 'session:cwd') lastCwd.set((payload as { id: number }).id, (payload as { cwd: string }).cwd);
  onSessionEvent?.(channel, payload);
  if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
});
const managedEnv = new ManagedEnv({
  file: path.join(app.getPath('userData'), 'env-vars.json'),
  home: os.homedir(),
  loginPath: () => loginPath(process.env as Record<string, string>, loginShell('/bin/sh')),
  onChange: () => {
    if (!win || win.isDestroyed()) return;
    win.webContents.send('env:changed', managedEnv.view());
    win.webContents.send('session:env-stale', sessions.staleSessions());
  },
});
useManagedEnv(managedEnv);
const childSessions = new ChildSessions(path.join(app.getPath('userData'), 'child-sessions.json'));
sessions.onChild = (sid) => childSessions.add(sid);
const sessionFavorites = new SessionFavorites(path.join(app.getPath('userData'), 'session-favorites.json'));
const markEntries = (projectId: string, entries: HistoryEntry[], favorites = sessionFavorites.of(projectId)): HistoryEntry[] => {
  const children = childSessions.all();
  return entries.map((e) => ({ ...e, ...(children.has(e.id) ? { child: true } : {}), ...(favorites.has(e.id) ? { favorite: true } : {}) }));
};
const builtinPlugins = new BuiltinPlugins(path.join(__dirname, 'plugins'), path.join(app.getPath('userData'), 'builtin-plugins.json'));
sessions.plugins = () => builtinPlugins.forSession();
const prelaunch = new PrelaunchStore(path.join(app.getPath('userData'), 'session-prelaunch.json'));
const prelaunchGate = new PrelaunchGate(
  prelaunch,
  new ActionApprovals(path.join(app.getPath('userData'), 'prelaunch-approvals.json')),
  (projectId) => {
    const project = projects.load().projects.find((p) => p.id === projectId);
    return project && current.file ? { name: project.name, workspace: current.file, repos: project.repos } : null;
  },
  async (command, place) => {
    const answers: PrelaunchAnswer[] = ['cancel', 'run', 'skip'];
    return answers[await askConsent(prelaunchDialog(command, place))] ?? 'cancel';
  },
);
sessions.prelaunch = (project, cwd) => prelaunchGate.command(project, cwd);
if (fs.existsSync(path.join(__dirname, 'agentd.js'))) sessions.agentd = path.join(__dirname, 'agentd.js');
const handoffs = new Handoffs((request) => {
  if (!win || win.isDestroyed()) return false;
  win.webContents.send('session:handoff', request);
  return true;
});
// Вкладку убирает интерфейс тем же путём, что крестик; без окна убирать нечего, и процесс завершается здесь.
const closeSession = (id: number): void => {
  if (win && !win.isDestroyed()) win.webContents.send('session:close', { id });
  else {
    sessions.kill(id);
    sessions.release(id);
  }
};
// Удалённая часть строится после MCP-сервера, которому нужны её инструменты: обращения идут через замыкания.
const remoteTools: RemoteToolsPort = {
  prepare: (host, repo, limits) => remote.prepare(host, repo, limits),
  report: (id, report) => remote.report(id, report),
  close: (id, keep, caller) => remote.close(id, keep, caller),
};
const hostsOf = (caller: number): string[] => projects.load().projects.find((p) => p.id === sessions.projectOf(caller))?.hosts ?? [];
const sessionsPort: SessionsPort = {
  dirsOf: (id) => sessions.dirsOf(id),
  peers: (id) => sessions.peers(id),
  say: (id, text) => sessions.say(id, text),
  kindOf: (id) => (sessions.remoteOf(id) ? 'remote' : sessions.dirsOf(id) ? 'local' : null),
  hostsOf,
  parentOf: (id) => sessions.parentOf(id),
  reportLocal: (id, report) => sessions.reportLocal(id, report),
  noteClosing: (id, caller) => sessions.noteClosing(id, caller),
  setTask: (id, task) => sessions.setTask(id, task),
};
const passportPort: PassportToolsPort = {
  isProbe: (id) => passport.isProbe(id),
  report: (caller, args) => passport.report(caller, args),
  isFix: (id) => passport.isFix(id),
  items: (caller) => passport.items(caller),
  close: (caller, args) => passport.close(caller, args),
};
const sideQuestions = new SideQuestions();
const asks = new AskDesk({ flag: sessions.askFlag, sync: (id) => sessions.sync(id), answered: (id) => sessions.answered(id) });
sessions.onEvent = (id, event) => asks.event(id, event);
const sessionTools = createSessionTools(sessionsPort, handoffs, closeSession, undefined, remoteTools, passportPort);
// Набор инструментов определяет токен вызывающей: сессия Cyborg и обычные чужих не видят.
const toolsOf = (caller: number): McpBackend => (caller === CYBORG_ID ? cyborg : sessionTools);
const mcpServer = new McpServer({ tools: (caller) => toolsOf(caller).tools(caller), call: (caller, name, args) => toolsOf(caller).call(caller, name, args) }, app.getVersion(), sideQuestions, asks);
// На Linux без связки ключей safeStorage шифрует постоянным ключом: такое хранение токен на диск не пускает.
const secretCrypt = {
  available: (): boolean => safeStorage.isEncryptionAvailable() && (process.platform !== 'linux' || safeStorage.getSelectedStorageBackend() !== 'basic_text'),
  encrypt: (text: string): Buffer => safeStorage.encryptString(text),
  decrypt: (data: Buffer): string => safeStorage.decryptString(data),
};
const claudeToken = new ClaudeTokenStore(path.join(app.getPath('userData'), 'remote-claude-token.bin'), secretCrypt);
const MIC_START_TIMEOUT_MS = 30_000;
const micStarts = new Map<number, (refusal: string | null) => void>();
const sendToWindow = (channel: string, payload: unknown): void => {
  if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
};
const mic = new MicBridge({
  lookup: (host, sid) => remote.idOfSid(host, sid),
  start: (stream, id) =>
    new Promise((resolve) => {
      if (!win || win.isDestroyed()) return resolve('окно Cyborg закрыто');
      const timer = setTimeout(() => settle('окно Cyborg не начало запись'), MIC_START_TIMEOUT_MS);
      const settle = (refusal: string | null): void => {
        clearTimeout(timer);
        micStarts.delete(stream);
        resolve(refusal);
      };
      micStarts.set(stream, settle);
      sendToWindow('mic:start', { stream, id });
    }),
  stop: (stream) => {
    micStarts.get(stream)?.('запись отменена');
    sendToWindow('mic:stop', { stream });
  },
});
const voiceOn = (host: string): boolean => projects.load().projects.some((p) => p.voiceHosts?.includes(host));
const remote = new RemoteSessions({
  ssh: systemSsh,
  bundle: bundleOf(fs.readFileSync(path.join(__dirname, 'agentd.js'), 'utf8')),
  sessions,
  mcp: mcpServer,
  originUrl: gitOriginUrl,
  emit: (channel, payload) => {
    if (channel === 'session:report') onSessionEvent?.(channel, payload);
    if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
  },
  closeTab: closeSession,
  alert: (title, text) => void dialog.showMessageBox({ type: 'warning', message: title, detail: text }),
  gitAuth: (urls) => collectGitAuth(urls, createCliRunner(app.getPath('userData'), undefined, HOST_AGNOSTIC_TOKEN_ENV)),
  claudeToken: () => claudeToken.get(),
  env: managedEnv,
  // Свои чтения каталога настроек Claude - все через inheritedClaudePaths.
  mirror: () => buildMirror({ home: os.homedir(), ...inheritedClaudePaths() }),
  memory: (repo) => readMemory(inheritedClaudePaths().configDir, repo),
  mic: (host) => (voiceOn(host) ? mic.socketFor(host) : null),
  onChild: (sid) => childSessions.add(sid),
});
ipcMain.on('mic:started', (_event, stream: unknown, refusal: unknown) => {
  if (typeof stream === 'number') micStarts.get(stream)?.(typeof refusal === 'string' ? refusal.slice(0, 300) : null);
});
ipcMain.on('mic:data', (_event, stream: unknown, data: unknown) => {
  if (typeof stream === 'number' && data instanceof Uint8Array) mic.write(stream, Buffer.from(data.buffer, data.byteOffset, data.byteLength));
});
ipcMain.on('mic:end', (_event, stream: unknown) => {
  if (typeof stream === 'number') mic.end(stream);
});
// Сессии создаёт окно, а оно грузится дольше, чем поднимается сервер; если порт не дали, сессии работают без MCP Cyborg.
mcpServer
  .listen()
  .then(() => {
    sessions.mcp = mcpServer;
    cyborgProcess.mcp = mcpServer;
  })
  .catch((error) => console.error('MCP-сервер Cyborg не запущен:', error));
const trackerSettings = new TrackerSettingsStore(path.join(app.getPath('userData'), 'trackers.json'));
const userData = app.getPath('userData');
const machineConfig = new MachineConfig(userData);
const prompts = new PromptStore(machineConfig);
const claudeMd = new ClaudeMdStore(path.join(inheritedClaudePaths().configDir, 'CLAUDE.md'));
const globalCommands = new CommandStore(machineConfig);
const runApprovals = new RunApprovals(path.join(userData, 'run-approvals.json'));
type Projects = Pick<ProjectStore, 'load' | 'save' | 'problem' | 'loadCommands' | 'saveCommands' | 'currentProject' | 'within' | 'layer' | 'saveLayer'>;
// Инстанс без воркспейса (отмена окна первого запуска): проектов нет, писать некуда.
const noWorkspace: Projects = {
  load: () => ({ projects: [], lastProjectId: null }),
  save: () => {
    throw new Error('Воркспейс не открыт');
  },
  problem: () => null,
  loadCommands: () => undefined,
  saveCommands: () => {
    throw new Error('Воркспейс не открыт');
  },
  currentProject: () => null,
  within: () => {
    throw new Error('Воркспейс не открыт');
  },
  layer: () => null,
  saveLayer: () => {
    throw new Error('Воркспейс не открыт');
  },
};
// Воркспейс выбирается в whenReady; замыкания ниже читают переменную при вызове.
let projects: Projects = noWorkspace;
let current: { file: string | null; legacy: boolean } = { file: null, legacy: false };
let heldLock: string | null = null;
// Поиск одного вида идёт один: новый запрос отменяет прежний и его git.
const searches = new SearchRunner();
const allowedPaths = new AllowedPaths(() => [...projects.load().projects.flatMap((p) => p.repos), ...sessions.liveDirs()]);
const runEnvDir = path.join(app.getPath('userData'), 'run-env');
removeOrphanedEnvFiles(runEnvDir);
const runs = createRunHandlers({
  envDir: runEnvDir,
  allowed: allowedPaths,
  approvals: runApprovals,
  confirm: runConfirm((options) => tell(options)),
  launch: launcherFor(process.platform, (cmd, args, options) => launchInstance(spawn as unknown as SpawnFn, cmd, args, options)),
});
const runFileChannel = runChannel(runs.run, (options) => tell(options));
const paths = createPathHandlers({
  allowed: allowedPaths,
  liveDirs: () => sessions.liveDirs(),
  listDir,
  listFiles: async (root) => (await gitFiles(root)) ?? walkFiles(root),
  searchText: (request) => searches.run<SearchReply>(`text:${request.root}`, (signal) => gitGrep(request, signal), { hits: [], truncated: false }),
  searchChanges: (request) => searches.run<SearchReply>(`changes:${request.root}`, (signal) => gitDiffSearch(request, signal), { hits: [], truncated: false }),
  readTextFile,
  writeTextFile,
  gitRoot,
  gitBranch,
  gitStatus,
  gitHeadContent,
});
const runCli = createCliRunner(app.getPath('userData'));
// Магазины, плагины и MCP читаются у Claude Code; из userData (вне репозиториев) он видит только настройки пользователя.
const claudeRun = createClaudeRunner();
const extensionsEnv = { run: claudeRun, home: os.homedir(), neutralDir: userData, ...inheritedClaudePaths() };
const hubStore = new HubStore(path.join(userData, 'hubs.json'));
const usageStore = new UsageStore(path.join(extensionsEnv.configDir, 'projects'), path.join(userData, 'extensions-usage.json'));
const extensions = createExtensionsHandlers({
  allowed: allowedPaths,
  load: (dirs) => loadExtensions(dirs, extensionsEnv),
  probe: (dir) => probeMcp(dir ?? userData, claudeRun),
  act: createActionRunner(claudeRun, userData),
  hubs: hubStore,
  fetchHub: (hub, force) => fetchHub(hub, undefined, force),
  usage: () => usageStore.read(),
});
const trackers = new TrackersService({
  run: runCli,
  remotes: gitRemotes,
  projects: () => projects.load(),
});

const mrs = new MrsService(trackers, runCli);
const jira = new JiraService(runCli, () => projects.load());
const taskHandlers = createTaskHandlers(trackers, new TaskDetailsService(runCli), openUrl);

// ---------- действия (фича 22) ----------
const actionStore = new ActionStore({
  machine: machineConfig,
  workspaceFile: () => current.file,
  commands: globalCommands,
  projects: { layer: () => projects.layer(), saveLayer: (patch) => projects.saveLayer(patch) },
});
const actionApprovals = new ActionApprovals(path.join(userData, 'action-approvals.json'));
const jobs = windowJobs(sendToWindow);
const sessionRefs = new SessionRefs();
// Корни удалённой сессии - клоны на хосте: главный процесс узнаёт их из ответов remote:create, discover, wake и restart.
const remoteRoots = new Map<number, string[]>();
const noteRemote = <T extends { id: number; roots: string[] }>(info: T): T => {
  if (info.roots.length) remoteRoots.set(info.id, info.roots);
  return info;
};
const actionsView = () => resolveActions(actionStore.load(), process.platform === 'darwin');

async function actionCtx(req: { sessionId?: number; projectId?: string }): Promise<ValueCtx> {
  const id = req.sessionId;
  const isRemote = id !== undefined && (remote.isRemote(id) || sessions.remoteOf(id) !== null);
  const owner = id !== undefined ? sessions.projectOf(id) : null;
  const projectId = owner ?? req.projectId ?? '';
  const repos = projects.load().projects.find((p) => p.id === projectId)?.repos ?? [];
  if (id === undefined || (owner === null && !isRemote)) return { projectId, place: 'tree', roots: repos };
  const info = isRemote ? null : sessions.cwdInfo(id);
  if (info) lastCwd.set(id, info.cwd);
  const refs = sessionRefs.get(id);
  const session = { id, remote: isRemote, exited: !isRemote && info === null, cwd: isRemote ? null : (info?.cwd ?? lastCwd.get(id) ?? null), task: refs.task, mr: refs.mr };
  // Дерево сессии берёт корнем git rev-parse --show-toplevel от cwd: тот же путь знает и главный процесс (NFR-22002).
  const top = info ? await gitRoot(info.cwd) : null;
  const roots = isRemote ? (remoteRoots.get(id) ?? []) : sessionRowRoots(repos, sessions.dirsOf(id) ?? [], info?.cwd ?? null, top);
  return { projectId, place: 'tree', roots, session };
}

const actionPorts: ValuePorts = {
  branch: async (root, sessionId) => {
    if (sessionId !== undefined && remote.isRemote(sessionId)) {
      const value = await remote.fsOp(sessionId, 'branch', root).catch(() => null);
      return typeof value === 'string' && value ? value : null;
    }
    return gitBranch(root);
  },
  prs: (projectId) => mrs.listMrs(projectId, 'all', [], false),
  allows: async (p) => allowedPaths.allows(p),
  exists: (p) => fs.promises.access(p).then(() => true, () => false),
  realpath: (p) => fs.promises.realpath(p),
};

// Открытые окна согласия: выход из Cyborg закрывает их как «Отмена».
const consents = new Set<AbortController>();
app.on('before-quit', () => {
  for (const c of consents) c.abort();
});
/** Номер нажатой кнопки; выход из Cyborg - «Отмена» (0). */
async function askConsent(question: Electron.MessageBoxOptions): Promise<number> {
  if (quitting) return 0;
  const controller = new AbortController();
  consents.add(controller);
  try {
    const options: Electron.MessageBoxOptions = { type: 'warning', ...question, signal: controller.signal };
    const { response } = win && !win.isDestroyed() ? await dialog.showMessageBox(win, options) : await dialog.showMessageBox(options);
    return controller.signal.aborted ? 0 : response;
  } finally {
    consents.delete(controller);
  }
}
const confirmConsent = async (info: ConsentInfo): Promise<boolean> => (await askConsent(consentDialog(info))) === 1;

const terminalLauncher = launcherFor(process.platform, (cmd, args, options) => launchInstance(spawn as unknown as SpawnFn, cmd, args, options));
const actionTerminal = actionTerminalPort({ processEnv: process.env, platform: process.platform, managed: { overlay: currentOverlay, ready: envReady }, runEnvDir, launch: terminalLauncher });

const actionRunner = createRunActions({
  view: actionsView,
  ctx: (req: RunRequest) => actionCtx(req),
  ports: actionPorts,
  approvals: actionApprovals,
  confirm: confirmConsent,
  focusConsent: () => {
    if (win && !win.isDestroyed()) win.focus();
  },
  platform: process.platform,
  env: () => withLoginShell(childEnvNow()),
  dirExists: (dir) => fs.promises.stat(dir).then((s) => s.isDirectory(), () => false),
  terminal: actionTerminal,
  jobs,
  jobEnv: () => sessionEnv({}),
  notify: (text) => void tell({ type: 'warning', message: text }),
});

/** Системное меню строки дерева: выбранная подпись либо null. Щелчок приходит после закрытия меню, поэтому null - с задержкой. */
function popupActions(items: MenuItem[]): Promise<string | null> {
  return new Promise((resolve) => {
    if (!win || win.isDestroyed()) return resolve(null);
    let done = false;
    const finish = (value: string | null): void => {
      if (done) return;
      done = true;
      resolve(value);
    };
    const mac = process.platform === 'darwin';
    const menu = Menu.buildFromTemplate(
      items.map((item) => item.separator ? { type: 'separator' as const } : ({
        label: mac ? item.text : item.text.replace(/&/g, '&&'),
        enabled: item.enabled,
        // Подсказка пункта есть только на macOS; на Linux сочетание и жест видны в окне «Кнопки».
        ...(mac && item.hint ? { toolTip: item.hint } : {}),
        click: () => finish(item.label),
      })),
    );
    menu.popup({ window: win, callback: () => setTimeout(() => finish(null), 100) });
  });
}

registerActionChannels(ipcMain, {
  approved: (text) => actionApprovals.has(text),
  menu: (req) =>
    openMenu(req, {
      view: actionsView,
      ctx: (r) => actionCtx(r),
      ports: actionPorts,
      runnable: (p) => runs.runnable(p),
      popup: popupActions,
      mac: process.platform === 'darwin',
    }),
  run: (req) => actionRunner.run(req),
  jobs,
});

const AWAY_AFTER_S = 180;
/** Простой по данным системы: null - она о нём не сообщает. */
function userAway(): boolean | null {
  const idle = app.isReady() ? powerMonitor.getSystemIdleState(AWAY_AFTER_S) : 'unknown';
  return idle === 'unknown' ? null : idle !== 'active';
}
const cyborgRoot = path.join(userData, 'cyborg-session');
const cyborgProcess = new SessionManager(cyborgRoot, (channel, payload) => cyborg.processEvent(channel, payload), undefined, undefined, cyborgSettings());
const cyborgWindow = new CyborgWindow({
  dist: __dirname,
  background: () => windowBackground(),
  beside: () => (win && !win.isDestroyed() ? win.getBounds() : undefined),
});
const TAB_CLOSE_TIMEOUT_MS = 10_000;
/** Вкладку закрывает интерфейс: исход виден по списку сессий. */
async function closeLocalTab(id: number): Promise<void> {
  sessions.noteClosing(id, CYBORG_ID);
  closeSession(id);
  const until = Date.now() + TAB_CLOSE_TIMEOUT_MS;
  while (sessions.info(id)) {
    if (Date.now() > until) throw new Error('вкладка ещё не закрылась: проверь её в окне Cyborg');
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}
const cyborg: CyborgService = new CyborgService({
  root: cyborgRoot,
  process: cyborgProcess,
  check: async (spec, signal) => {
    if (!cyborgProcess.mcp) return 'сервер инструментов Cyborg не запущен';
    await envReady();
    if (signal.aborted) return 'запуск отменён';
    cyborgProcess.writeSettings();
    return checkSet(cyborgProcess.mcp, CYBORG_ID, cyborgProcess.settingsFile, spec, signal);
  },
  tabs: {
    all: () => sessions.all(),
    info: (id) => sessions.info(id),
    sync: (id) => sessions.sync(id),
    say: (id, text) => sessions.say(id, text),
    open: (project, repo, prompt) => handoffs.request({ project }, repo, prompt),
    close: async (id, late) => {
      if (sessions.remoteOf(id)) return remote.close(id, false, undefined, true, late);
      await closeLocalTab(id);
      return '';
    },
  },
  work: new WorkSource({
    ready: envReady,
    run: runCli,
    mrs: new MrsService(trackers, runCli),
    trackers,
    jira,
    hasJira: (id) => projects.load().projects.some((p) => p.id === id && p.jira?.enabled),
    prompts: () => prompts.load(),
    open: (project, repo, prompt, start) => handoffs.request({ project }, repo, prompt, undefined, {}, start),
    tabs: () => sessions.all().flatMap(({ id, state }) => (state === 'exited' ? [] : [{ id, ...sessionRefs.get(id) }])),
  }),
  // Служба создаётся ниже, когда готовы хранилища: порт обращается к ней при вызове.
  controls: {
    list: (project) => buttons.list(project),
    check: (name, args, project) => buttons.check(name, args, project),
    apply: (name, args, project) => buttons.tool(name, args, project),
  },
  projects: () =>
    projects.load().projects.map(({ id, name, repos, description, trackers: on, jira: issues }) => ({
      id,
      name,
      repos,
      description,
      trackers: [on.github && 'GitHub', on.gitlab && 'GitLab', issues?.enabled && 'Jira'].filter((t) => typeof t === 'string'),
    })),
  workspace: () => (current.file ? { file: current.file, name: workspaceDisplayName(current.file) } : null),
  topic: () => telegram.general(),
  away: userAway,
  focused: () => (win && !win.isDestroyed() && win.isFocused() ? activeTab : null),
  watched: () => cyborgWindow.focused,
  notify: (title, body) => menuState.notifications && showNotification(CYBORG_NOTICE, title, body, () => cyborgWindow.open()),
  onView: (view) => {
    cyborgWindow.send('cyborg:view', view);
    sendToWindow('cyborg-tab:changed', cyborgTab(view));
  },
  onData: (output) => cyborgWindow.send('cyborg:data', output),
});
cyborgProcess.onEvent = (_id, event) => cyborg.hook(event);
registerCyborgChannels(ipcMain, cyborgWindow, cyborg);
// Главному окну - состояние, открытие, включение и модель: ввод, карточки и журнал остаются у окна сессии.
ipcMain.handle('cyborg-tab:view', () => cyborgTab(cyborg.view()));
ipcMain.on('cyborg-tab:open', () => cyborgWindow.open());
ipcMain.handle('cyborg-tab:enable', (_event, on: unknown) => cyborg.setEnabled(on === true));
ipcMain.handle('cyborg-tab:model', (_event, model: unknown) => cyborg.setModel(model));
ipcMain.on('console:font', (_event, family: unknown) => cyborgWindow.setFont(family));
let activeTab: number | null = null;
ipcMain.on('session:active', (_event, id: unknown) => {
  activeTab = typeof id === 'number' ? id : null;
});

const tellTelegram = (): void => sendToWindow('telegram:changed', telegram.view());
const speech = new Speech({
  root: path.join(userData, 'speech'),
  fetch: async (url, signal) => {
    const { status, body } = await net.fetch(url, { signal });
    return { status, body: body as AsyncIterable<Uint8Array> | null };
  },
  listen: listenVoice,
  names: () => projects.load().projects.map((p) => p.name),
  onChange: tellTelegram,
});
const telegram = new TelegramService({
  userData,
  crypt: secretCrypt,
  fetch: ((url, init) => net.fetch(url, init)) as Fetch,
  speech,
  ports: {
    sessions,
    asks,
    speech,
    projectName: (id) => projects.load().projects.find((p) => p.id === id)?.name ?? id,
    remoteSid: (id) => remote.sidOf(id),
    away: userAway,
    isAlive,
    bootedAt: () => Date.now() - os.uptime() * 1000,
  },
  workspace: () => (current.file ? { file: current.file, name: workspaceDisplayName(current.file) } : null),
  workspaces: {
    recent: () => readRecent(userData),
    exists: isRegularFile,
    isOpen: (file) => isWorkspaceBusy(file).busy,
    open: async (file) => {
      const result = await openWorkspaceFile(file, openDeps);
      return 'missing' in result ? 'файла больше нет' : 'error' in result ? result.error : null;
    },
  },
  onChange: tellTelegram,
  dispatcher: cyborg,
});
onSessionEvent = (channel, payload) => {
  if (channel === 'session:exit') asks.drop((payload as { id: number }).id);
  telegram.sessionEvent(channel, payload);
  cyborg.tabEvent(channel, payload);
};

let quitting = false;
app.on('before-quit', () => {
  quitting = true;
});

// Число файлов с несохранённой правкой сообщает интерфейс: закрытие окна и смена воркспейса её потеряли бы.
let unsavedEdits = 0;

/** Закрытие окна, выход и смена воркспейса завершают все сессии: как и закрытие вкладки, они спрашивают, пока сессия работает. */
/** Один источник каталога настроек Claude для всех собственных чтений Cyborg: управляемый CLAUDE_CONFIG_DIR сюда не доходит. */
function inheritedClaudePaths(): ReturnType<typeof claudePaths> {
  return claudePaths(os.homedir(), process.env, process.platform);
}

function confirmEndSessions(button?: string, detail?: string): boolean {
  return confirmEnd(
    {
      unsavedEdits: () => unsavedEdits,
      sessions: () => sessions.count(),
      jobs: () => jobs.count(),
      ask: (question) => dialog.showMessageBoxSync(win!, { type: 'warning', ...question }),
    },
    button,
    detail,
  );
}

const windowBackground = () => (nativeTheme.shouldUseDarkColors ? '#1e1e1e' : '#ffffff');

// Настройки интерфейса (localStorage) живут в сессии воркспейса; прежний projects.json остаётся в сессии по умолчанию.
function windowSession(): Electron.Session {
  if (!current.file) return session.fromPartition('cyborg-no-workspace');
  if (current.legacy) return session.defaultSession;
  const dir = sessionDirOf(userData, current.file);
  fs.mkdirSync(dir, { recursive: true });
  return session.fromPath(dir);
}

function createWindow(bounds?: Electron.Rectangle): void {
  win = new BrowserWindow({
    width: 1600,
    height: 1000,
    ...bounds,
    title: 'Cyborg',
    icon: path.join(__dirname, 'icon.png'),
    backgroundColor: windowBackground(),
    webPreferences: {
      session: windowSession(),
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  // Выход уже начался (before-quit: подтверждено в меню, сигнал SIGINT/SIGTERM, завершение сеанса ОС) - окно не спрашивает.
  win.on('close', (event) => {
    if (!quitting && !confirmEndSessions()) event.preventDefault();
  });
  win.on('closed', () => {
    cyborgWindow.destroy();
    closeListeners();
  });
  // Ссылки открываются браузером системы через url:open, а не окном Electron с preload и доступом к каналам.
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (event) => event.preventDefault());
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
}

nativeTheme.on('updated', () => {
  win?.setBackgroundColor(windowBackground());
  cyborgWindow.recolor();
});

ipcMain.handle('dialog:pickDir', async (_event, defaultPath?: string) => {
  const result = await dialog.showOpenDialog(win!, { properties: ['openDirectory'], defaultPath });
  return paths.picked(result.canceled ? null : result.filePaths[0]);
});
ipcMain.handle('dialog:pickWorkspaceDir', async (_event, defaultPath?: unknown) => {
  const result = await dialog.showOpenDialog(win!, {
    title: 'Папка файла воркспейса',
    buttonLabel: 'Выбрать',
    properties: ['openDirectory', 'createDirectory'],
    defaultPath: typeof defaultPath === 'string' ? defaultPath : undefined,
  });
  return result.canceled ? null : result.filePaths[0];
});
ipcMain.handle('workspace:info', () => ({
  file: current.file,
  name: current.file && !current.legacy ? workspaceDisplayName(current.file) : null,
  home: os.homedir(),
  sep: path.sep,
}));
// Путь от интерфейса открывается, только если главный процесс сам предложил его ответом exists: иначе открытый чужой файл затирался бы первым сохранением.
let offeredWorkspace: string | null = null;
ipcMain.handle('workspace:create', async (_event, raw: unknown) => {
  offeredWorkspace = null;
  const outcome = await createAndOpen(raw, openDeps);
  if ('exists' in outcome) offeredWorkspace = canonicalWorkspace((raw as { file: string }).file);
  if ('error' in outcome || 'exists' in outcome) return outcome;
  await report(outcome.opened, '');
  return {};
});
ipcMain.handle('workspace:open', async (_event, file: unknown) => {
  if (typeof file !== 'string' || offeredWorkspace === null || canonicalWorkspace(file) !== offeredWorkspace) throw new Error('Некорректные аргументы workspace:open');
  offeredWorkspace = null;
  return report(await openWorkspaceFile(file, openDeps), file);
});
const passport = new PassportService({
  projects: () => projects.load().projects,
  localFile: path.join(app.getPath('userData'), 'passport-local.json'),
  emit: (channel, payload) => sendToWindow(channel, payload),
  claudeAvailable: systemClaudeAvailable,
  sessionTree: (id, repo) => sessionTree(repo, sessions.cwdInfo(id)),
});
onSessionExit = (id) => {
  passport.sessionEnded(id);
  sideQuestions.drop(id);
};
ipcMain.handle('passport:view', (_event, projectId: unknown) => passport.view(projectId));
ipcMain.handle('passport:act', (_event, projectId: unknown, action: unknown) => passport.act(projectId, action));
ipcMain.handle('projects:load', () => projects.load());
ipcMain.handle('projects:problem', () => {
  projects.load();
  return projects.problem();
});
ipcMain.handle('projects:save', async (_event, state: unknown) => {
  const result = await saveProjectsState(state, projects, trackers);
  remote.refreshVoice();
  return result;
});
ipcMain.handle('commands:load', () => {
  const project = projects.currentProject();
  return { ...actionStore.load(), projectName: project?.name ?? null, snapshots: { global: actionStore.snapshot('global'), ...(project ? { workspace: actionStore.snapshot('workspace') } : {}) } };
});
const buttons = new ButtonsService({
  commands: globalCommands,
  prompts,
  workspace: () => {
    const project = projects.currentProject();
    return { open: project !== null, id: project?.id, name: project?.name ?? null, load: () => projects.loadCommands(), save: (commands) => projects.saveCommands(commands) };
  },
  mac: process.platform === 'darwin',
  announce: (notice) => win?.webContents.send('buttons:changed', notice),
  inProject: (id, fn) => projects.within(id, fn),
  actions: actionStore,
  approvals: actionApprovals,
});
ipcMain.handle('commands:save', (_event, text: unknown, scope: unknown) => buttons.saveText(text, scope));
ipcMain.handle('buttons:save', (_event, request: unknown) => buttons.save(request));
ipcMain.handle('buttons:apply', (_event, request: unknown) => buttons.apply(request));
ipcMain.handle('buttons:undo', (_event, id: unknown) => buttons.undo(id));
ipcMain.handle('prompts:load', () => prompts.read());
ipcMain.handle('claude-md:load', () => claudeMd.read());
ipcMain.handle('claude-md:save', (_event, text: unknown, base: unknown) => claudeMd.save(text, base));
ipcMain.handle('path:open', async (_event, file: unknown) => {
  const target = openablePath(file, os.homedir());
  if ('error' in target) await tell({ type: 'warning', message: target.error });
  else await showInSystemApp(target.path);
});
ipcMain.handle('path:trash', async (_event, file: unknown): Promise<string | null> => {
  try {
    await shell.trashItem(allowedPaths.trashTarget(file));
    return null;
  } catch (error) {
    return (error as Error).message || 'не удалось удалить';
  }
});
ipcMain.handle('url:open', async (_event, url: unknown) => {
  const target = webUrl(url);
  if (target) await openUrl(target);
});
ipcMain.handle('config:reveal', (_event, kind: unknown) => {
  if (kind === 'claude-md') return showInSystemApp(claudeMd.file, 'Claude Code работает без глобальных инструкций. Сохраните текст в редакторе, чтобы файл появился.');
});
ipcMain.handle('session:create', async (_event, projectId: unknown, cwd: unknown, addDirs: unknown, start?: unknown) => {
  await envReady();
  const project = sessionProject(projects.load(), projectId, cwd, addDirs)?.id;
  if (!project) throw new Error('Каталог не входит в репозитории проекта');
  const handedOff = typeof start === 'object' && start !== null && 'handoff' in start;
  // Срок передачи идёт, пока её не забрали: вопрос о команде для неё - после take.
  if (!handedOff) await prelaunchGate.ready(project);
  if (start === undefined) return sessions.create(project, cwd as string, addDirs as string[]);
  if (typeof start === 'object' && start !== null && 'passport' in start) {
    // Промпты паспорта строит главный процесс: из окна идут только вид и способность.
    const request = (start as { passport: unknown }).passport as { kind?: unknown; capability?: unknown };
    if (request?.kind === 'probe') {
      const probe = await passport.prepareProbe(project);
      if (probe.cwd !== cwd) throw new Error('Проба идёт в главном репозитории проекта');
      const id = sessions.create(project, probe.cwd, probe.addDirs, probe.prompt);
      passport.registerProbe(id, probe.run);
      return id;
    }
    if (request?.kind === 'fix') {
      return passport.startFix(project, request.capability, cwd, (fix) => sessions.create(project, fix.cwd, fix.addDirs, fix.prompt));
    }
    throw new Error('Некорректный старт сессии');
  }
  if (typeof start === 'object' && start !== null && 'handoff' in start) {
    // Промпт передачи в канал не ходит: интерфейс знает только ключ, текст хранит главный процесс.
    const handoff = handoffs.take(start.handoff, cwd);
    if (!handoff) throw new Error('Переданная задача не найдена или устарела');
    try {
      await prelaunchGate.ready(project);
      const id = sessions.create(project, cwd as string, addDirs as string[], handoff.prompt, undefined, handoff.from, handoff.choice);
      noteStartRefs(sessionRefs, id, handoff.start);
      handoff.resolve(id);
      return id;
    } catch (error) {
      handoff.reject(new Error(String(error instanceof Error ? error.message : error).slice(0, 500)));
      throw error;
    }
  }
  if (typeof start !== 'object' || start === null) throw new Error('Некорректный старт сессии');
  // Текст первого сообщения строит главный процесс: из окна идут подпись и строка либо ссылка на задачу или MR.
  return startSession(
    {
      firstMessage: (action) => actionRunner.firstMessage(project, action as { label: string; row: never }),
      prompt: (s) => validateSessionStart(s, prompts.load()),
      create: (prompt) => sessions.create(project, cwd as string, addDirs as string[], prompt),
      refs: sessionRefs,
    },
    start,
  );
});
// Удалённая сессия: аргументы из интерфейса проверяются против проекта; запись в клоны и смена ветки каналов не имеют (ADR-0020).
ipcMain.handle('remote:create', async (_event, arg: unknown) => {
  const input = (typeof arg === 'object' && arg !== null ? arg : {}) as Record<string, unknown>;
  const project = projects.load().projects.find((p) => p.id === input.projectId);
  if (!project) throw new Error('Проект не найден');
  if (typeof input.handoff === 'string') {
    const handoff = handoffs.take(input.handoff, input.repo);
    if (!handoff?.remote) throw new Error('Переданная задача не найдена или устарела');
    try {
      const args = validateRemoteCreate({ host: handoff.remote.host, repo: input.repo, branch: handoff.remote.branch, prompt: handoff.prompt }, project);
      if (typeof args === 'string') throw new Error(args);
      const info = noteRemote(await remote.create(project, args, { origin: 'tool', keep: handoff.remote.keep, spawnedBy: handoff.from, limits: handoff.remote.limits, choice: handoff.choice }));
      handoff.resolve(info.id);
      return info;
    } catch (error) {
      handoff.reject(new Error(String(error instanceof Error ? error.message : error).slice(0, 500)));
      throw error;
    }
  }
  const args = validateHumanRemoteCreate(input, project);
  if (typeof args === 'string') throw new Error(args);
  return noteRemote(await remote.create(project, args, { origin: 'human' }));
});
ipcMain.handle('remote:discover', (_event, projectId: unknown) => {
  const project = projects.load().projects.find((p) => p.id === projectId);
  return project?.hosts?.length ? remote.discover(project).then((infos) => infos.map(noteRemote)) : [];
});
ipcMain.handle('remote:fs', (_event, id: unknown, op: unknown, target: unknown) => {
  const args = validateRemoteFs(id, op);
  if (!args) throw new Error('Некорректные аргументы remote:fs');
  return remote.fsOp(args.id, args.op, target);
});
ipcMain.handle('remote:search', (_event, id: unknown, mode: unknown, request: unknown) => {
  const valid = validateSearchRequest(request);
  if (typeof id !== 'number' || (mode !== 'text' && mode !== 'changes') || !valid) throw new Error('Некорректные аргументы поиска');
  return remote.search(id, mode, valid);
});
ipcMain.handle('history:list', async (_event, projectId: unknown) => {
  const project = projects.load().projects.find((p) => p.id === projectId);
  if (!project) return [];
  const favorites = sessionFavorites.of(project.id);
  return markEntries(project.id, listHistory(project.repos, undefined, undefined, favorites), favorites);
});
// Отдельно от локальных: «История» показывает свои строки сразу, не дожидаясь ssh к хостам.
ipcMain.handle('history:remote', async (_event, projectId: unknown) => {
  const project = projects.load().projects.find((p) => p.id === projectId);
  if (!project?.hosts?.length) return { entries: [], unreachable: [] };
  const found = await remote.history(project);
  return { ...found, entries: markEntries(project.id, found.entries) };
});
ipcMain.handle('history:favorite', (_event, projectId: unknown, id: unknown, on: unknown) => {
  const project = projects.load().projects.find((p) => p.id === projectId);
  if (!project || typeof on !== 'boolean') throw new Error('Некорректная отметка сессии');
  sessionFavorites.set(project.id, id, on);
});
ipcMain.handle('remote:wake', (_event, projectId: unknown, host: unknown, sid: unknown) => {
  const project = projects.load().projects.find((p) => p.id === projectId);
  if (!project || typeof host !== 'string' || typeof sid !== 'string') throw new Error('Некорректное пробуждение сессии');
  return remote.wake(project, host, sid).then(noteRemote);
});
ipcMain.handle('remote:remove-asleep', async (_event, projectId: unknown, host: unknown, sid: unknown) => {
  const project = projects.load().projects.find((p) => p.id === projectId);
  if (!project || typeof host !== 'string' || typeof sid !== 'string') throw new Error('Некорректное удаление сессии');
  const refused = await remote.removeAsleep(project, host, sid);
  if (!refused) sessionFavorites.set(project.id, sid, false);
  return refused;
});
ipcMain.handle('remote:disk', (_event, projectId: unknown, host: unknown) => {
  const project = projects.load().projects.find((p) => p.id === projectId);
  if (!project || typeof host !== 'string') throw new Error('Некорректный запрос места на хосте');
  return remote.disk(project, host);
});
ipcMain.handle('remote:purge', (_event, projectId: unknown, host: unknown, sids: unknown, force: unknown) => {
  const project = projects.load().projects.find((p) => p.id === projectId);
  if (!project || typeof host !== 'string' || !Array.isArray(sids)) throw new Error('Некорректное удаление сессий');
  return remote.purge(project, host, sids as string[], force === true);
});
ipcMain.handle('telegram:view', () => telegram.view());
ipcMain.handle('telegram:speech', (_event, action: unknown) => {
  if (action === 'install') void speech.install();
  else if (action === 'cancel') speech.cancel();
  else if (action === 'remove') speech.remove();
  return telegram.view();
});
ipcMain.handle('telegram:set-token', (_event, value: unknown) => telegram.setToken(value));
ipcMain.handle('telegram:clear-token', () => telegram.clearToken());
ipcMain.handle('telegram:enable', (_event, on: unknown) => telegram.setEnabled(on));
ipcMain.handle('telegram:settings', (_event, value: unknown) => telegram.setSettings(value));
ipcMain.handle('telegram:unbind', () => telegram.unbind());
ipcMain.handle('telegram:new-code', () => telegram.newCode());
ipcMain.handle('env:view', () => managedEnv.view());
ipcMain.handle('env:save', (_event, defs: unknown) => (managedEnv.save(defs), managedEnv.view()));
ipcMain.handle('env:select', (_event, name: unknown, candidate: unknown) => managedEnv.select(name, candidate));
ipcMain.handle('env:unset', (_event, name: unknown) => managedEnv.unset(name));
ipcMain.handle('env:untouch', (_event, name: unknown) => managedEnv.untouch(name));
ipcMain.handle('env:remove', (_event, name: unknown) => managedEnv.remove(name));
ipcMain.handle('env:cancel', (_event, name: unknown) => managedEnv.cancel(name));
ipcMain.handle('env:names', () => managedEnv.inheritedNames());
ipcMain.handle('env:reveal', (_event, name: unknown) => managedEnv.reveal(name));
ipcMain.handle('env:failure-output', (_event, name: unknown) => managedEnv.failureOutput(name));
const prelaunchProject = (projectId: unknown): string => {
  const project = projects.load().projects.find((p) => p.id === projectId);
  if (!project) throw new Error('Проект не найден');
  return project.id;
};
ipcMain.handle('prelaunch:view', (_event, projectId: unknown) => ({ command: prelaunch.of(prelaunchProject(projectId)), direnv: direnvCommand(loginShell('/bin/bash')) }));
ipcMain.handle('prelaunch:save', (_event, projectId: unknown, command: unknown) => prelaunchGate.save(prelaunchProject(projectId), command));
ipcMain.handle('env:stale', () => sessions.staleSessions());
// Перезапуск с новым окружением: локальная продолжается с --resume, удалённая засыпает и просыпается на хосте.
ipcMain.handle('session:restart', async (_event, projectId: unknown, id: unknown) => {
  await envReady();
  if (typeof id !== 'number') throw new Error('Некорректный перезапуск сессии');
  if (remote.hostOf(id)) {
    const project = projects.load().projects.find((p) => p.id === projectId);
    if (!project) throw new Error('Проект не найден');
    return { remote: noteRemote(await remote.restart(project, id)) };
  }
  // Вопрос до остановки процесса: отказ не должен оставить вкладку без сессии.
  const own = sessions.restartInfo(id)?.project;
  if (own) await prelaunchGate.ready(own);
  return sessions.restart(id);
});
ipcMain.handle('remote:claude-token:status', () => claudeToken.status());
ipcMain.handle('remote:claude-token:set', (_event, value: unknown) => claudeToken.set(value));
ipcMain.handle('remote:claude-token:clear', () => claudeToken.clear());
ipcMain.handle('history:delete', (_event, projectId: unknown, repo: unknown, id: unknown) => {
  const project = projects.load().projects.find((p) => p.id === projectId);
  if (!project || typeof repo !== 'string' || !project.repos.includes(repo) || !isSessionId(id)) throw new Error('Некорректное удаление сессии');
  deleteHistory(repo, id);
  sessionFavorites.set(project.id, id, false);
});
ipcMain.handle('history:cwd', (_event, projectId: unknown, repo: unknown, id: unknown) => {
  const project = projects.load().projects.find((p) => p.id === projectId);
  if (!project || typeof repo !== 'string' || !project.repos.includes(repo) || !isSessionId(id)) return null;
  return resumeCwd(repo, id) ?? null;
});
ipcMain.handle('session:resume', (_event, projectId: unknown, cwd: unknown, addDirs: unknown, id: unknown, parent?: unknown) =>
  resumeSession(
    { envReady, prelaunchReady: (project) => prelaunchGate.ready(project), projects: () => projects.load(), historyExists, isSessionId, projectOf: (n) => sessions.projectOf(n), create: (...args) => sessions.create(...args) },
    projectId,
    cwd,
    addDirs,
    id,
    parent,
  ),
);
ipcMain.handle('trackers:status', () => trackers.status());
ipcMain.handle('tasks:list', (_event, projectId: unknown, assignedToMe: unknown, tracked: unknown, recheck: unknown) =>
  taskHandlers.list(projectId, assignedToMe, tracked, recheck),
);
ipcMain.handle('tasks:details', (_event, selection: unknown, ref: unknown) => taskHandlers.details(selection, ref));
ipcMain.handle('tasks:sessionDetails', (_event, ref: unknown) => taskHandlers.sessionDetails(ref));
ipcMain.handle('tasks:open', (_event, arg: unknown) => taskHandlers.open(arg));
ipcMain.handle('jira:status', () => jira.status());
ipcMain.handle('jira:list', (_event, projectId: unknown, recheck: unknown) => {
  if (typeof projectId !== 'string' || typeof recheck !== 'boolean') throw new Error('Некорректные аргументы jira:list');
  return jira.list(projectId, recheck);
});
ipcMain.handle('jira:projects', (_event, recheck: unknown) => {
  if (typeof recheck !== 'boolean') throw new Error('Некорректные аргументы jira:projects');
  return jira.projects(recheck);
});
ipcMain.handle('jira:suggest', async (_event, repos: unknown) => {
  if (!Array.isArray(repos)) throw new Error('Некорректные аргументы jira:suggest');
  // Ветки читаются только у репозиториев сохранённых проектов (как git:branches).
  return jira.suggest(await suggestBranches(repos, projectRepo, gitBranches));
});
ipcMain.handle('jira:details', (_event, projectId: unknown, key: unknown) => {
  if (typeof projectId !== 'string') throw new Error('Некорректные аргументы jira:details');
  return jira.details(projectId, key);
});
ipcMain.handle('jira:open', async (_event, projectId: unknown, key: unknown) => {
  if (typeof projectId !== 'string') throw new Error('Некорректные аргументы jira:open');
  const res = await jira.url(projectId, key);
  if ('error' in res) return { error: res.error };
  try {
    await openUrl(res.url);
    return {};
  } catch (error) {
    return { error: (error as Error).message || 'браузер не открылся' };
  }
});
ipcMain.handle('mrs:list', (_event, projectId: unknown, filter: unknown, tracked: unknown, recheck: unknown) => {
  const args = validateMrListArgs(projectId, filter, tracked, recheck);
  if (!args) throw new Error('Некорректные аргументы mrs:list');
  return mrs.listMrs(args.projectId, args.filter, args.tracked, args.recheck);
});
ipcMain.handle('mrs:open', async (_event, arg: unknown) => {
  const ref = validateRef(arg);
  if (!ref) throw new Error('Некорректные аргументы mrs:open');
  try {
    await openUrl(mrUrl(ref));
    return {};
  } catch (error) {
    return { error: (error as Error).message || 'браузер не открылся' };
  }
});
ipcMain.handle('mrs:details', (_event, id: unknown) => {
  const valid = validateMrDetailsArgs(id);
  if (valid === null) throw new Error('Некорректные аргументы mrs:details');
  return mrs.details(valid);
});
// Аргументы не проверены: SessionManager отбрасывает недопустимые (session-args.ts), главный процесс не бросает.
ipcMain.on('session:input', (_event, id: unknown, data: unknown) => {
  asks.keys(id, data);
  sessions.write(id, data);
});
ipcMain.handle('side:ask', (_event, id: unknown, prompt: unknown, askId: unknown) =>
  typeof id === 'number' && typeof prompt === 'string' && isSideId(askId) ? sideQuestions.ask(id, prompt, askId) : { ok: false, reason: 'bad-request' },
);
ipcMain.on('side:cancel', (_event, id: unknown, askId: unknown) => {
  if (typeof id === 'number' && isSideId(askId)) sideQuestions.cancel(id, askId);
});
ipcMain.on('session:resize', (_event, id: unknown, cols: unknown, rows: unknown) => sessions.resize(id, cols, rows));
ipcMain.on('session:kill', (_event, id: unknown) => sessions.kill(id));
ipcMain.on('session:release', (_event, id: unknown) => {
  sessions.release(id);
  if (typeof id === 'number') {
    sessionRefs.drop(id);
    remoteRoots.delete(id);
    lastCwd.delete(id);
  }
});
ipcMain.on('session:handoffFailed', (_event, hid: unknown, reason: unknown) => handoffs.fail(hid, reason));

// Без ссылки уведомление собирает GC, и клик по нему уже некому обработать.
const shownNotifications = new Map<number | symbol, Notification>();
const CYBORG_NOTICE = Symbol('cyborg');
function showNotification(key: number | symbol, title: string, body: string, onClick: () => void): void {
  if (!Notification.isSupported()) return;
  shownNotifications.get(key)?.close();
  const notification = new Notification({ title, body, icon: path.join(__dirname, 'icon.png') });
  const forget = () => {
    if (shownNotifications.get(key) === notification) shownNotifications.delete(key);
  };
  notification.on('click', () => {
    forget();
    onClick();
  });
  notification.on('close', forget);
  // Разрешение на уведомления снято или демона уведомлений нет: показа не будет, держать ссылку незачем.
  notification.on('failed', forget);
  shownNotifications.set(key, notification);
  notification.show();
}
ipcMain.on('session:notify', (_event, rawId: unknown, rawTitle: unknown, rawBody: unknown) => {
  const args = validateNotifyArgs(rawId, rawTitle, rawBody);
  if (!args) return;
  const { id, title, body } = args;
  showNotification(notificationKey(id), title, body, () => {
    if (!win || win.isDestroyed()) return;
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
    win.webContents.send('session:reveal', { id });
  });
});
ipcMain.on('session:unnotify', (_event, id: unknown) => {
  if (typeof id !== 'number') return;
  shownNotifications.get(id)?.close();
  shownNotifications.delete(id);
});

// Выключатель хранит интерфейс (FR-1015: главный процесс на диск настроек не пишет).
ipcMain.on('notifications:state', (_event, enabled: boolean) => {
  menuState.notifications = enabled === true;
  if (enabled !== true) {
    for (const notification of shownNotifications.values()) notification.close();
    shownNotifications.clear();
  }
});
ipcMain.on('project:selected', (_event, selected: unknown) => {
  menuState.hasProject = selected === true;
  for (const id of [PROJECT_PROPERTIES_MENU_ID, ...Object.values(SEARCH_MENU_IDS), ...Object.values(EXTENSIONS_MENU_IDS)]) {
    const item = Menu.getApplicationMenu()?.getMenuItemById(id);
    if (item) item.enabled = menuState.hasProject;
  }
});
ipcMain.handle('fs:list', (_event, dir: unknown) => paths.list(dir));
ipcMain.handle('fs:files', (_event, root: unknown) => paths.files(root));
ipcMain.handle('search:text', (_event, request: unknown) => paths.searchText(request));
ipcMain.handle('search:changes', (_event, request: unknown) => paths.searchChanges(request));
ipcMain.handle('extensions:load', (_event, request: unknown) => extensions.load(request));
ipcMain.handle('extensions:probe', (_event, dir: unknown) => extensions.probe(dir));
ipcMain.handle('extensions:act', (_event, action: unknown) => extensions.act(action));
ipcMain.handle('extensions:usage', () => extensions.usage());
ipcMain.handle('hubs:list', () => extensions.hubList());
ipcMain.handle('hubs:change', (_event, op: unknown) => {
  try {
    return { hubs: extensions.hubApply(op) };
  } catch (error) {
    return { error: (error as Error).message };
  }
});
ipcMain.handle('builtins:list', () => builtinPlugins.list());
ipcMain.handle('builtins:set', async (_event, name: unknown, enabled: unknown) => {
  try {
    return { plugins: await builtinPlugins.set(name, enabled) };
  } catch (error) {
    return { error: (error as Error).message };
  }
});
ipcMain.handle('hubs:fetch', (_event, id: unknown, force: unknown) => extensions.hubFetch(id, force));
registerRunChannels((channel, listener) => ipcMain.handle(channel, listener), runs, runFileChannel);
ipcMain.handle('fs:read', (_event, file: unknown) => paths.read(file));
ipcMain.handle('fs:write', (_event, request: unknown) => paths.write(request));
ipcMain.on('edits:unsaved', (_event, count: unknown) => {
  unsavedEdits = Number.isInteger(count) && (count as number) > 0 ? (count as number) : 0;
});
ipcMain.handle('git:root', (_event, dir: unknown) => paths.root(dir));
ipcMain.handle('git:branch', (_event, root: unknown) => paths.branch(root));
ipcMain.handle('git:status', (_event, root: unknown) => paths.status(root));
const projectRepo = (root: unknown): root is string => typeof root === 'string' && projects.load().projects.some((p) => p.repos.includes(root));
ipcMain.handle('git:branches', (_event, root: unknown) => {
  if (!projectRepo(root)) throw new Error('Некорректные аргументы git:branches');
  return gitBranches(root);
});
ipcMain.handle('git:switch', async (_event, root: unknown, branch: unknown) => {
  if (!projectRepo(root) || typeof branch !== 'string') throw new Error('Некорректные аргументы git:switch');
  if (sessions.uses(root)) return { error: 'в репозитории работает сессия Claude: веткой управляет она' };
  try {
    await gitSwitch(root, branch);
    return {};
  } catch (error) {
    return { error: (error as Error).message };
  }
});
ipcMain.handle('git:headContent', (_event, file: unknown) => paths.headContent(file));

const menuState = { hasProject: false, notifications: true };

const fail = (reason: string): void => {
  dialog.showErrorBox('Cyborg', reason);
  app.exit(1);
};

function quitWithConfirm(): void {
  if (confirmEndSessions()) app.quit();
}

const tell = (options: Electron.MessageBoxOptions) => (win && !win.isDestroyed() ? dialog.showMessageBox(win, options) : dialog.showMessageBox(options));

async function openUrl(url: string): Promise<void> {
  const error = await openTarget(url, { fallback: (target) => shell.openExternal(target).then(() => '', (e: Error) => e.message || 'браузер не открылся') });
  if (error) throw new Error(error);
}

async function showInSystemApp(file: string, missing = 'Действуют встроенные значения. Сохраните их в редакторе, чтобы файл появился.'): Promise<void> {
  if (!fs.existsSync(file)) {
    await tell({ type: 'info', message: `Файла ${file} ещё нет`, detail: missing });
    return;
  }
  const error = await openTarget(file, { fallback: (target) => shell.openPath(target) });
  if (error) await tell({ type: 'error', message: `Не удалось открыть ${file}`, detail: error });
}

// На macOS меню общее с окном «Сессия Cyborg»: настройки открываются в главном, его и поднимаем.
function openSettings(section?: SettingsSection): void {
  if (!win || win.isDestroyed()) return;
  if (!win.isFocused()) {
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
  }
  win.webContents.send('menu:settings', section ?? null);
}

function rebuildMenu(): void {
  const workspace: WorkspaceMenu = {
    recent: readRecent(userData),
    home: os.homedir(),
    hasWorkspace: current.file !== null,
    hasProject: menuState.hasProject,
    replace: () => void replaceFromMenu(),
    open: () => void chooseWorkspace(),
    create: () => win?.webContents.send('menu:create-workspace'),
    openRecent: (file) => void openRecent(file),
    newProject: () => win?.webContents.send('menu:project', 'new'),
    editProject: () => win?.webContents.send('menu:project', 'edit'),
    editButtons: () => win?.webContents.send('menu:buttons'),
    editClaudeMd: () => win?.webContents.send('menu:claude-md'),
    settings: openSettings,
    search: (mode) => win?.webContents.send('menu:search', mode),
    extensions: (tab) => win?.webContents.send('menu:extensions', tab),
    openUrl: (url) => void openUrl(url).catch(() => undefined),
  };
  Menu.setApplicationMenu(
    Menu.buildFromTemplate(
      appMenuTemplate(process.platform, quitWithConfirm, workspace),
    ),
  );
}

/** Воркспейс становится текущим: хранилище проектов, замок (уже взятый вызывающим), «Недавние». */
function adoptWorkspace(input: string, locked: boolean): void {
  const file = canonicalWorkspace(input);
  current = { file, legacy: isLegacyWorkspace(userData, file) };
  projects = new ProjectStore(file, () => trackerSettings.load(), undefined, path.join(userData, 'passport-local.json'));
  heldLock = locked ? file : null;
  touchRecent(userData, file);
}

function openHere(input: string): OpenResult {
  const file = canonicalWorkspace(input);
  const lock = tryLock(file);
  if (lock.status === 'busy') return { busy: { pid: lock.pid, lock: lockPathOf(file) } };
  adoptWorkspace(file, lock.status === 'locked');
  const old = win;
  createWindow(old && !old.isDestroyed() ? old.getBounds() : undefined);
  // Новое окно уже есть, поэтому window-all-closed не срабатывает; ответ на вызов из старого окна уходит до его уничтожения.
  if (old && !old.isDestroyed()) setImmediate(() => old.destroy());
  menuState.hasProject = false;
  rebuildMenu();
  cyborg.reload();
  telegram.refresh();
  return { ok: true };
}

const openDeps: OpenDeps = {
  userData,
  hasWorkspace: () => current.file !== null,
  openHere,
  launch: (file) =>
    envReady().then(() =>
      launchInstance(
        spawn as unknown as SpawnFn,
        process.execPath,
        launchArgs({ packaged: app.isPackaged, appPath: app.getAppPath(), userData, argv: process.argv, file }),
        { env: childEnvNow() },
      ),
    ),
};

/** true - воркспейс открыт; иначе исход назван окном, и вызывающий не закрывает свои диалоги. */
async function report(result: OpenResult, file: string): Promise<boolean> {
  if ('ok' in result) return true;
  if (!win || win.isDestroyed()) return false;
  if ('busy' in result) {
    const { pid, lock } = result.busy;
    await dialog.showMessageBox(win, {
      type: 'info',
      message: 'Воркспейс уже открыт',
      detail: `${lock.slice(0, -'.lock'.length)}${pid ? `\nПроцесс ${pid}` : ''}\nЕсли Cyborg с ним не запущен, удалите ${lock}`,
    });
  } else if ('missing' in result) {
    await dialog.showMessageBox(win, { type: 'error', message: 'Файл воркспейса не найден', detail: file });
  } else {
    await dialog.showMessageBox(win, { type: 'error', message: 'Не удалось запустить Cyborg', detail: result.error });
  }
  return false;
}

async function chooseWorkspace(): Promise<void> {
  if (!win) return;
  const result = await dialog.showOpenDialog(win, {
    title: 'Открыть воркспейс в новом окне',
    buttonLabel: 'Открыть',
    properties: ['openFile'],
    filters: WORKSPACE_FILTERS,
    defaultPath: readOpenDir(userData),
  });
  if (result.canceled || !result.filePaths[0]) return;
  rememberOpenDir(userData, result.filePaths[0]);
  await report(await openWorkspaceFile(result.filePaths[0], openDeps), result.filePaths[0]);
}

async function replaceFromMenu(): Promise<void> {
  if (!win) return;
  const result = await dialog.showOpenDialog(win, {
    title: 'Открыть воркспейс',
    buttonLabel: 'Открыть',
    properties: ['openFile'],
    filters: WORKSPACE_FILTERS,
    defaultPath: readOpenDir(userData),
  });
  const file = result.filePaths[0];
  if (result.canceled || !file) return;
  rememberOpenDir(userData, file);
  const previous = heldLock;
  const outcome = replaceWorkspace(file, {
    current: current.file,
    confirm: () => confirmEndSessions('Открыть', 'При смене воркспейса они будут завершены.'),
    endSessions: () => {
      sessions.killAll();
      jobs.killAll();
      telegram.pause();
      cyborg.close();
      remote.closeLinks();
    },
    openHere,
    releasePrevious: () => {
      if (previous) releaseLock(previous);
    },
  });
  if (!('cancelled' in outcome)) await report(outcome, file);
}

async function openRecent(file: string): Promise<void> {
  const result = await openRecentWorkspace(file, openDeps);
  await report(result, file);
  if ('missing' in result) rebuildMenu();
}

/** Воркспейс запуска: --workspace, иначе последний свободный из «Недавних», иначе прежний projects.json, иначе пусто (окно первого запуска). */
function chooseStartupWorkspace(): boolean {
  const arg = parseWorkspaceArg(process.argv, argvCwd(process.env, process.cwd()));
  if (arg.kind === 'error') {
    fail(arg.reason);
    return false;
  }
  if (arg.kind === 'file') {
    const file = canonicalWorkspace(arg.file);
    const problem = directoryProblem(file);
    if (problem) {
      fail(problem);
      return false;
    }
    const lock = tryLock(file);
    if (lock.status === 'busy') {
      fail(`Воркспейс уже открыт\n${file}${lock.pid ? `\nПроцесс ${lock.pid}` : ''}\nЕсли Cyborg с ним не запущен, удалите ${lockPathOf(file)}`);
      return false;
    }
    adoptWorkspace(file, lock.status === 'locked');
    return true;
  }
  let locked = false;
  const start = resolveStartup({
    recent: readRecent(userData),
    legacyFile: canonicalWorkspace(legacyFileOf(userData)),
    isFile: isRegularFile,
    isLegacy: (file) => isLegacyWorkspace(userData, file),
    tryLock: (file) => {
      const lock = tryLock(file);
      locked = lock.status === 'locked';
      return lock.status === 'busy' ? 'busy' : 'ok';
    },
  });
  if (start.kind === 'workspace') adoptWorkspace(start.file, locked);
  return true;
}

const releaseHeldLock = (): void => {
  if (heldLock) releaseLock(heldLock);
};
app.on('will-quit', releaseHeldLock);
app.on('will-quit', () => telegram.close());
app.on('will-quit', () => speech.close());
app.on('will-quit', () => {
  cyborg.close();
  cyborgProcess.killAll();
});
app.on('will-quit', removeOwnEnvFiles);
// Фоновые команды не переживают Cyborg: группы снимаются при выходе, в том числе по SIGINT/SIGTERM (Electron ведёт их в will-quit).
process.on('exit', releaseHeldLock);
process.on('exit', () => telegram.close());
bindJobsTeardown(
  (listener) => app.on('will-quit', listener),
  (listener) => process.on('exit', listener),
  jobs,
);

app.whenReady().then(() => {
  // icon у BrowserWindow на macOS не действует: в Dock остался бы значок Electron.
  app.dock?.setIcon(path.join(__dirname, 'icon.png'));
  if (!chooseStartupWorkspace()) return;
  app.setAboutPanelOptions({ applicationName: 'Cyborg', applicationVersion: __APP_VERSION__, website: DOCS_URL, iconPath: path.join(__dirname, 'icon.png') });
  rebuildMenu();
  // Список «Недавних» общий для инстансов: другой мог изменить его, пока это окно было в фоне.
  app.on('browser-window-focus', rebuildMenu);
  void managedEnv.start();
  managedEnv.watch();
  void trackers.warmAuth();
  createWindow();
  cyborg.reload();
  telegram.start();
  speech.sweep();
});
app.on('window-all-closed', () => {
  telegram.close();
  cyborg.close();
  managedEnv.dispose();
  sessions.killAll();
  cyborgProcess.killAll();
  remote.closeLinks();
  mic.close();
  mcpServer.close();
  app.quit();
});
