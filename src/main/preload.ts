import { contextBridge, ipcRenderer, webUtils } from 'electron';
import type { ActionReply, BuiltinPlugin, ExtensionsAction, ExtensionsReply, ExtensionsRequest, Hub, HubContent, HubOp, ProbeReply, UsageReply } from '../shared/extensions';
import type { SearchReply, SearchRequest } from '../shared/search-pattern';
import type { ButtonsNotice, ButtonsSaveReply, ButtonsSaveRequest } from './buttons-service';
import type { ActionsConfig, CommandsScope, FileLayer } from './commands';
import type { JobView } from './action-jobs';
import type { MenuRequest } from './action-menu';
import type { RunOutcome, RunRequest } from './action-run';
import type { LayerSnapshot } from './action-store';
import type { RowRef } from '../shared/actions';
import type { DirEntry, WriteReply } from './files';
import type { Branches } from './git';
import type { HistoryEntry } from './history';
import type { JiraDetailsResult, JiraListResult, JiraProjectsResult, JiraStatus, JiraSuggestion } from './jira';
import type { MrDetailsResult, MrFilter, MrListResult, MrRef, SessionStart } from './mrs';
import type { ProjectsProblem, ProjectsState } from './projects';
import type { PassportView } from '../shared/passport';
import type { EnvView } from '../shared/env-vars';
import type { CyborgModel, CyborgTab } from '../shared/cyborg';
import type { SpeechAction, TelegramSettings, TelegramView } from '../shared/telegram';
import type { SideAnswer } from '../shared/side-question';
import type { TaskDetailsResult } from './task-details';
import type { ClaudeTokenStatus } from './remote/claude-token';
import type { HostDisk, PurgeResult } from '../shared/host-disk';
import type { RemoteHistory, RemoteInfo } from './remote/remote-sessions';
import type { TaskRef, TasksResult, TrackersStatus } from './trackers';

export interface WorkspaceInfo {
  file: string | null;
  name: string | null;
  home: string;
  sep: string;
}

export type WorkspaceCreateReply = { error?: string; exists?: true };

export type LoadedCommands = ActionsConfig & { projectName: string | null; snapshots: Partial<Record<FileLayer, LayerSnapshot>> };

const api = {
  platform: process.platform,
  pickDir: (defaultPath?: string): Promise<string | null> => ipcRenderer.invoke('dialog:pickDir', defaultPath),
  pickWorkspaceDir: (defaultPath?: string): Promise<string | null> => ipcRenderer.invoke('dialog:pickWorkspaceDir', defaultPath),
  workspaceInfo: (): Promise<WorkspaceInfo> => ipcRenderer.invoke('workspace:info'),
  createWorkspace: (request: unknown): Promise<WorkspaceCreateReply> => ipcRenderer.invoke('workspace:create', request),
  openWorkspace: (file: string): Promise<boolean> => ipcRenderer.invoke('workspace:open', file),
  projectSelected: (selected: boolean): void => ipcRenderer.send('project:selected', selected),
  loadProjects: (): Promise<ProjectsState> => ipcRenderer.invoke('projects:load'),
  projectsProblem: (): Promise<ProjectsProblem | null> => ipcRenderer.invoke('projects:problem'),
  saveProjects: (state: ProjectsState): Promise<void> => ipcRenderer.invoke('projects:save', state),
  passportView: (projectId: string): Promise<PassportView> => ipcRenderer.invoke('passport:view', projectId),
  passportAct: (projectId: string, action: unknown): Promise<PassportView> => ipcRenderer.invoke('passport:act', projectId, action),
  cyborgTab: (): Promise<CyborgTab | null> => ipcRenderer.invoke('cyborg-tab:view'),
  openCyborg: (): void => ipcRenderer.send('cyborg-tab:open'),
  cyborgEnable: (on: boolean): Promise<void> => ipcRenderer.invoke('cyborg-tab:enable', on),
  cyborgModel: (model: CyborgModel): Promise<void> => ipcRenderer.invoke('cyborg-tab:model', model),
  telegramView: (): Promise<TelegramView> => ipcRenderer.invoke('telegram:view'),
  telegramSetToken: (token: string): Promise<TelegramView> => ipcRenderer.invoke('telegram:set-token', token),
  telegramClearToken: (): Promise<TelegramView> => ipcRenderer.invoke('telegram:clear-token'),
  telegramEnable: (on: boolean): Promise<TelegramView> => ipcRenderer.invoke('telegram:enable', on),
  telegramSettings: (settings: TelegramSettings): Promise<TelegramView> => ipcRenderer.invoke('telegram:settings', settings),
  telegramUnbind: (): Promise<TelegramView> => ipcRenderer.invoke('telegram:unbind'),
  telegramSpeech: (action: SpeechAction): Promise<TelegramView> => ipcRenderer.invoke('telegram:speech', action),
  telegramNewCode: (): Promise<TelegramView> => ipcRenderer.invoke('telegram:new-code'),
  envView: (): Promise<EnvView> => ipcRenderer.invoke('env:view'),
  envSave: (defs: unknown): Promise<EnvView> => ipcRenderer.invoke('env:save', defs),
  envSelect: (name: string, candidate: string): Promise<{ ok: true } | { ok: false; reason: string }> => ipcRenderer.invoke('env:select', name, candidate),
  envUnset: (name: string): Promise<void> => ipcRenderer.invoke('env:unset', name),
  envUntouch: (name: string): Promise<void> => ipcRenderer.invoke('env:untouch', name),
  envRemove: (name: string): Promise<void> => ipcRenderer.invoke('env:remove', name),
  envCancel: (name: string): Promise<void> => ipcRenderer.invoke('env:cancel', name),
  envReveal: (name: string): Promise<string | null> => ipcRenderer.invoke('env:reveal', name),
  envFailureOutput: (name: string): Promise<string | null> => ipcRenderer.invoke('env:failure-output', name),
  envNames: (): Promise<string[]> => ipcRenderer.invoke('env:names'),
  /** Команда проекта перед запуском claude и готовая строка direnv для оболочки запуска. */
  prelaunchView: (projectId: string): Promise<{ command: string; direnv: string }> => ipcRenderer.invoke('prelaunch:view', projectId),
  prelaunchSave: (projectId: string, command: string): Promise<void> => ipcRenderer.invoke('prelaunch:save', projectId, command),
  envStale: (): Promise<{ id: number; names: string[]; noRestart?: true }[]> => ipcRenderer.invoke('env:stale'),
  /** Перезапуск сессии с новым окружением: локальная продолжается с --resume, удалённая засыпает и просыпается. */
  restartSession: (projectId: string, id: number): Promise<{ resume?: string; parent?: number; remote?: RemoteInfo }> => ipcRenderer.invoke('session:restart', projectId, id),
  /** Вопрос по выделению форку сессии через её мод cyborg-ask. */
  sideAsk: (id: number, prompt: string, askId: string): Promise<SideAnswer> => ipcRenderer.invoke('side:ask', id, prompt, askId),
  sideCancel: (id: number, askId: string): void => ipcRenderer.send('side:cancel', id, askId),
  loadCommands: (): Promise<LoadedCommands> => ipcRenderer.invoke('commands:load'),
  saveCommands: (text: string, scope: CommandsScope): Promise<{ error?: string }> => ipcRenderer.invoke('commands:save', text, scope),
  loadPrompts: (): Promise<{ raw: unknown; problem?: string }> => ipcRenderer.invoke('prompts:load'),
  saveButtons: (request: ButtonsSaveRequest): Promise<ButtonsSaveReply> => ipcRenderer.invoke('buttons:save', request),
  /** Одобрен ли каждый текст консольной команды; не больше 200 текстов за вызов. */
  actionsApproved: (texts: string[]): Promise<boolean[]> => ipcRenderer.invoke('actions:approved', texts),
  /** Системное меню строки дерева: выбранная подпись либо null. */
  actionMenu: (req: MenuRequest): Promise<string | null> => ipcRenderer.invoke('actions:menu', req),
  /** Запуск действия: в канал идут только поля RunRequest. */
  runAction: (req: RunRequest): Promise<RunOutcome> =>
    ipcRenderer.invoke('actions:run', {
      place: req.place,
      label: req.label,
      ...(req.row ? { row: { root: req.row.root, rel: req.row.rel, kind: req.row.kind } } : {}),
      ...(req.sessionId !== undefined ? { sessionId: req.sessionId } : {}),
      ...(req.projectId !== undefined ? { projectId: req.projectId } : {}),
    }),
  actionJobs: (): Promise<JobView[]> => ipcRenderer.invoke('actions:jobs'),
  stopAction: (id: number): Promise<void> => ipcRenderer.invoke('actions:stop', id),
  closeAction: (id: number): Promise<void> => ipcRenderer.invoke('actions:close', id),
  onActionJobs: (listener: (list: JobView[]) => void): void => void ipcRenderer.on('actions:jobs-changed', (_event, list: JobView[]) => listener(list)),
  /** Ссылки сессии на задачу и MR для {task} и {pr}: сессии, чьё начало главный процесс не видел. */
  applyButtons: (request: unknown): Promise<{ error?: string }> => ipcRenderer.invoke('buttons:apply', request),
  undoButtons: (id: number): Promise<{ error?: string }> => ipcRenderer.invoke('buttons:undo', id),
  onButtonsChanged: (listener: (notice: ButtonsNotice) => void): void => void ipcRenderer.on('buttons:changed', (_event, notice: ButtonsNotice) => listener(notice)),
  loadClaudeMd: (): Promise<{ text: string; problem?: string }> => ipcRenderer.invoke('claude-md:load'),
  saveClaudeMd: (text: string, base: string): Promise<{ error?: string }> => ipcRenderer.invoke('claude-md:save', text, base),
  /** Путь из вывода сессии - в приложении системы по умолчанию; о неудаче сообщает главный процесс. */
  openPath: (file: string): Promise<void> => ipcRenderer.invoke('path:open', file),
  /** Файл можно запустить в системном терминале (бит, shebang или расширение); команду и хэш считает главный процесс. */
  runnable: (file: string): Promise<boolean> => ipcRenderer.invoke('file:runnable', file),
  /** Запуск файла в системном терминале; предупреждение, одобрение и сообщения об ошибках - в главном процессе. */
  runFile: (file: string): Promise<void> => ipcRenderer.invoke('file:run', file),
  /** Файл или каталог дерева - в корзину; строка - причина отказа, null - удалено. */
  trashPath: (file: string): Promise<string | null> => ipcRenderer.invoke('path:trash', file),
  /** http(s)-ссылка - в браузере системы; иные схемы главный процесс отбрасывает. */
  openUrl: (url: string): Promise<void> => ipcRenderer.invoke('url:open', url),
  /** Глобальный CLAUDE.md в приложении системы по умолчанию; о неудаче сообщает главный процесс. */
  revealConfig: (kind: 'claude-md'): Promise<void> => ipcRenderer.invoke('config:reveal', kind),
  createSession: (
    projectId: string,
    cwd: string,
    addDirs: string[],
    start?: SessionStart | { passport: { kind: 'probe' } | { kind: 'fix'; capability: string } } | { action: { label: string; row: RowRef } },
  ): Promise<number> =>
    ipcRenderer.invoke('session:create', projectId, cwd, addDirs, start),
  /** Удалённая сессия: либо {projectId, host, repo, branch, prompt?}, либо {projectId, handoff, repo} по передаче от сессии. */
  createRemoteSession: (request: { projectId: string; host?: string; repo: string; branch?: string; handoff?: string }): Promise<RemoteInfo> =>
    ipcRenderer.invoke('remote:create', request),
  remoteDiscover: (projectId: string): Promise<RemoteInfo[]> => ipcRenderer.invoke('remote:discover', projectId),
  /** Чтение клонов удалённой сессии: записи и смены ветки у канала нет. */
  remoteFs: (id: number, op: 'list' | 'read' | 'root' | 'branch' | 'status' | 'head' | 'files', path: string): Promise<unknown> => ipcRenderer.invoke('remote:fs', id, op, path),
  /** Поиск по клонам удалённой сессии на хосте. */
  remoteSearch: (id: number, mode: 'text' | 'changes', request: SearchRequest): Promise<SearchReply> => ipcRenderer.invoke('remote:search', id, mode, request),
  listHistory: (projectId: string): Promise<HistoryEntry[]> => ipcRenderer.invoke('history:list', projectId),
  listRemoteHistory: (projectId: string): Promise<RemoteHistory> => ipcRenderer.invoke('history:remote', projectId),
  /** Спящая удалённая сессия из «Истории»: claude --resume на хосте. */
  remoteWake: (projectId: string, host: string, sid: string): Promise<RemoteInfo> => ipcRenderer.invoke('remote:wake', projectId, host, sid),
  /** Удаление спящей: клоны убираются; непустой ответ - отказ уборки для окна. */
  remoteRemoveAsleep: (projectId: string, host: string, sid: string): Promise<string> => ipcRenderer.invoke('remote:remove-asleep', projectId, host, sid),
  /** Место на хосте и сессии, которые его занимают. */
  remoteDisk: (projectId: string, host: string): Promise<HostDisk> => ipcRenderer.invoke('remote:disk', projectId, host),
  /** force - удалить и клоны с незапушенной работой. */
  remotePurge: (projectId: string, host: string, sids: string[], force: boolean): Promise<PurgeResult[]> =>
    ipcRenderer.invoke('remote:purge', projectId, host, sids, force),
  /** Токен claude setup-token удалённых агентов: значение в интерфейс не возвращается. */
  claudeTokenStatus: (): Promise<ClaudeTokenStatus> => ipcRenderer.invoke('remote:claude-token:status'),
  setClaudeToken: (value: string): Promise<ClaudeTokenStatus> => ipcRenderer.invoke('remote:claude-token:set', value),
  clearClaudeToken: (): Promise<ClaudeTokenStatus> => ipcRenderer.invoke('remote:claude-token:clear'),
  deleteHistory: (projectId: string, repo: string, id: string): Promise<void> =>
    ipcRenderer.invoke('history:delete', projectId, repo, id),
  favoriteHistory: (projectId: string, id: string, on: boolean): Promise<void> => ipcRenderer.invoke('history:favorite', projectId, id, on),
  resumeCwd: (projectId: string, repo: string, id: string): Promise<string | null> => ipcRenderer.invoke('history:cwd', projectId, repo, id),
  resumeSession: (projectId: string, cwd: string, addDirs: string[], id: string, parent?: number): Promise<number> =>
    ipcRenderer.invoke('session:resume', projectId, cwd, addDirs, id, parent),
  trackersStatus: (): Promise<TrackersStatus> => ipcRenderer.invoke('trackers:status'),
  listTasks: (projectId: string, assignedToMe: boolean, tracked: TaskRef[], recheck: boolean): Promise<TasksResult> =>
    ipcRenderer.invoke('tasks:list', projectId, assignedToMe, tracked, recheck),
  taskDetails: (selection: number, ref: TaskRef): Promise<TaskDetailsResult> => ipcRenderer.invoke('tasks:details', selection, ref),
  sessionTaskDetails: (ref: TaskRef): Promise<TaskDetailsResult> => ipcRenderer.invoke('tasks:sessionDetails', ref),
  openTask: (ref: TaskRef): Promise<{ error?: string }> => ipcRenderer.invoke('tasks:open', ref),
  jiraStatus: (): Promise<JiraStatus> => ipcRenderer.invoke('jira:status'),
  listJira: (projectId: string, recheck: boolean): Promise<JiraListResult> => ipcRenderer.invoke('jira:list', projectId, recheck),
  jiraProjects: (recheck: boolean): Promise<JiraProjectsResult> => ipcRenderer.invoke('jira:projects', recheck),
  jiraSuggest: (repos: string[]): Promise<JiraSuggestion[]> => ipcRenderer.invoke('jira:suggest', repos),
  jiraDetails: (projectId: string, key: string): Promise<JiraDetailsResult> => ipcRenderer.invoke('jira:details', projectId, key),
  openJira: (projectId: string, key: string): Promise<{ error?: string }> => ipcRenderer.invoke('jira:open', projectId, key),
  listMrs: (projectId: string, filter: MrFilter, tracked: MrRef[], recheck: boolean): Promise<MrListResult> =>
    ipcRenderer.invoke('mrs:list', projectId, filter, tracked, recheck),
  openMr: (ref: MrRef): Promise<{ error?: string }> => ipcRenderer.invoke('mrs:open', ref),
  mrDetails: (id: number): Promise<MrDetailsResult | null> => ipcRenderer.invoke('mrs:details', id),
  input: (id: number, data: string): void => ipcRenderer.send('session:input', id, data),
  /** Ответ на mic:start: null - захват начат, строка - отказ. */
  micStarted: (stream: number, refusal: string | null): void => ipcRenderer.send('mic:started', stream, refusal),
  micData: (stream: number, pcm: Uint8Array): void => ipcRenderer.send('mic:data', stream, pcm),
  micEnd: (stream: number): void => ipcRenderer.send('mic:end', stream),
  resize: (id: number, cols: number, rows: number): void => ipcRenderer.send('session:resize', id, cols, rows),
  kill: (id: number): void => ipcRenderer.send('session:kill', id),
  release: (id: number): void => ipcRenderer.send('session:release', id),
  /** Вкладку по передаче от сессии открыть не удалось: причина вернётся передавшей модели. */
  activeSession: (id: number | null): void => ipcRenderer.send('session:active', id),
  handoffFailed: (hid: string, reason: string): void => ipcRenderer.send('session:handoffFailed', hid, reason),
  notify: (id: number, title: string, body: string): void => ipcRenderer.send('session:notify', id, title, body),
  unnotify: (id: number): void => ipcRenderer.send('session:unnotify', id),
  notificationsState: (enabled: boolean): void => ipcRenderer.send('notifications:state', enabled),
  consoleFont: (family: string): void => ipcRenderer.send('console:font', family),
  listDir: (dir: string): Promise<DirEntry[]> => ipcRenderer.invoke('fs:list', dir),
  listFiles: (root: string): Promise<string[]> => ipcRenderer.invoke('fs:files', root),
  searchText: (request: SearchRequest): Promise<SearchReply> => ipcRenderer.invoke('search:text', request),
  searchChanges: (request: SearchRequest): Promise<SearchReply> => ipcRenderer.invoke('search:changes', request),
  loadExtensions: (request: ExtensionsRequest): Promise<ExtensionsReply> => ipcRenderer.invoke('extensions:load', request),
  probeMcp: (dir: string | null): Promise<ProbeReply> => ipcRenderer.invoke('extensions:probe', dir),
  extensionsAct: (action: ExtensionsAction): Promise<ActionReply> => ipcRenderer.invoke('extensions:act', action),
  extensionsUsage: (): Promise<UsageReply> => ipcRenderer.invoke('extensions:usage'),
  listHubs: (): Promise<Hub[]> => ipcRenderer.invoke('hubs:list'),
  changeHubs: (op: HubOp): Promise<{ hubs?: Hub[]; error?: string }> => ipcRenderer.invoke('hubs:change', op),
  listBuiltins: (): Promise<BuiltinPlugin[]> => ipcRenderer.invoke('builtins:list'),
  setBuiltin: (name: string, enabled: boolean): Promise<{ plugins?: BuiltinPlugin[]; error?: string }> => ipcRenderer.invoke('builtins:set', name, enabled),
  fetchHub: (id: string, force = false): Promise<HubContent> => ipcRenderer.invoke('hubs:fetch', id, force),
  readFile: (file: string): Promise<{ content?: string; error?: string }> => ipcRenderer.invoke('fs:read', file),
  /** Перезапись Markdown правкой; разошёлся с base - conflict, если не force. */
  writeFile: (request: { file: string; content: string; base: string; force?: boolean }): Promise<WriteReply> => ipcRenderer.invoke('fs:write', request),
  /** Сколько файлов с несохранённой правкой: закрытие окна спросит про них. */
  reportUnsaved: (count: number): void => ipcRenderer.send('edits:unsaved', count),
  gitRoot: (dir: string): Promise<string | null> => ipcRenderer.invoke('git:root', dir),
  gitBranch: (root: string): Promise<string | null> => ipcRenderer.invoke('git:branch', root),
  gitStatus: (root: string): Promise<Record<string, string>> => ipcRenderer.invoke('git:status', root),
  gitBranches: (root: string): Promise<Branches> => ipcRenderer.invoke('git:branches', root),
  gitSwitch: (root: string, branch: string): Promise<{ error?: string }> => ipcRenderer.invoke('git:switch', root, branch),
  gitHeadContent: (file: string): Promise<string | null> => ipcRenderer.invoke('git:headContent', file),
  pathForFile: (file: File): string => webUtils.getPathForFile(file),
  on: <T>(channel: string, listener: (payload: T) => void): (() => void) => {
    const handler = (_event: unknown, payload: T) => listener(payload);
    ipcRenderer.on(channel, handler);
    return () => ipcRenderer.removeListener(channel, handler);
  },
};

contextBridge.exposeInMainWorld('cyborg', api);

export type CyborgApi = typeof api;
