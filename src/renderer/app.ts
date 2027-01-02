import { FitAddon } from '@xterm/addon-fit';
import { Terminal } from '@xterm/xterm';
import type { HistoryEntry } from '../main/history';
import type { CommandButton, Placeholder, PlaceholderValues } from '../main/commands';
import type { JiraIssue } from '../main/jira';
import type { Project, ProjectsState } from '../main/projects';
import type { Mr, MrIntent, MrListResult, MrRef } from '../main/mrs';
import type { Task, TaskRef, TasksResult } from '../main/trackers';
import { basename, byId, el } from './dom';
import { ago } from './ago';
import { acceptsDrop, dropIntoSession, pastePaths } from './drop-path';
import { bindTreeActions } from './tree-actions';
import { initJobNotices } from './action-jobs';
import { resolveActions, type ActionsView } from '../main/action-layers';
import type { RowRef } from '../shared/actions';
import { childSlot, moveItem } from './reorder';
import { addRunButton } from './run-button';
import { clickSelection, sessionsCount } from './selection';
import { historyMatch, historyOrder } from './history-model';
import { windowTitle } from './title';
import { canCreateWorkspace, fileAfterDir, fileAfterEdit, fileAfterName, initialFileField, projectsProblemText, type FileField } from './workspace-text';
import { initSourcesSection } from './sources';
import { CommandBars, type CommandTarget } from './command-bar';
import { pickPr } from './command-values';
import { initButtonsDialog } from './buttons-dialog';
import { onLaunchButtonsChanged, reloadLaunchButtons } from './launch-buttons';
import { initClaudeMdEditor } from './claude-md-editor';
import { ipcErrorText } from './ipc-error';
import { taskHeader } from './task-header';
import { decideStart, StartGuard, TaskSessionRegistry } from './task-flow';
import { findMr, mrSessionLabel, mrTooltip } from './mr-model';
import { neighborAfterClose } from './neighbor';
import { returnTarget } from './panel-return';
import { RenderTickets } from './render-ticket';
import { asMenuItem, bindList, rove } from './list-keys';
import { bindTabDrag, bindTablist, markTab, selectTab } from './tabs';
import { ExtensionsDialog, type ExtensionsTab } from './extensions-dialog';
import { PassportUi } from './passport-dialog';
import { EnvPage } from './env-page';
import { TelegramPage } from './telegram-page';
import { staleTitle, type EnvView } from '../shared/env-vars';
import type { CyborgTab } from '../shared/cyborg';
import type { TelegramView } from '../shared/telegram';
import { SearchDialog, type SearchMode } from './search-dialog';
import { TrackerPanel } from './panel';
import { StatusHub } from './status';
import { findTask, hasSources, sessionLabel, taskTooltip } from './task-model';
import { contextTooltip, type SessionContext } from './session-context';
import { onThemeChange, sessionColor, terminalTheme } from './theme';
import { rootLabel as sessionRootLabel, treeRoots as sessionTreeRoots } from './roots';
import { bindTree, replaceTree, TreeView, type TreeRoot } from './tree';
import { applyMonacoFontSize, applyMonacoTheme, FileViewer, type Viewer } from './viewer';
import { MarkdownViewer } from './md-viewer';
import { isMarkdown } from './md-links';
import { localFs, remoteFs, type FsPort } from './fs-port';
import type { ClaudeTokenStatus } from '../main/remote/claude-token';
import { diskRows, diskSummary, purgeCalls, purgePlan, purgeReport } from './host-disk';
import { formatBytes, type HostDisk } from '../shared/host-disk';
import type { RemoteInfo } from '../main/remote/remote-sessions';
import { DEFAULT_FONT_SIZE, loadFontSize, saveFontSize, stepFontSize, WheelStepper } from './font-size';
import { bundledFontReady, FONT_AREAS, loadFamily, panelStack, terminalStack, type FontArea } from './fonts';
import { FontsPage } from './fonts-page';
import { CyborgPage } from './cyborg-page';
import { SettingsDialog } from './settings-dialog';
import type { SettingsSection } from '../shared/settings';
import { WaitNotifier } from './notify';
import { hasCommandKey, isClipboardKey, isMac, shortcut, type ModifierState } from './platform';
import { osc52Allowed, osc52Text } from './osc52';
import { OutputGate } from './output-gate';
import { RemotePaste } from './remote-paste';
import { osc8Handler, termLinkProvider, type LinkOpeners } from './term-links';
import { initMic } from './mic';
import { restartPlan } from './restart-plan';
import { AppSelection, ShiftTap } from './shift-tap';
import { SideDialog } from './side-dialog';

interface FileTab {
  viewer: Viewer;
  rootLabel: string;
  tab: HTMLElement;
  pane: HTMLElement;
}

/** Сессия Claude Code со своим деревом и своими вкладками файлов - изолированное рабочее пространство. */
interface Session {
  id: number;
  project: Project;
  repo: string;
  cwd: string;
  root: string;
  exited: boolean;
  /** Задача трекера, из которой начата сессия; живёт только в памяти интерфейса. */
  task?: Task;
  /** MR/PR, из которого начата сессия; тоже только в памяти интерфейса. */
  mr?: Mr;
  /** Задача Jira, из которой начата сессия; тоже только в памяти интерфейса. */
  jira?: JiraIssue;
  /** Номер вкладки сессии, открывшей эту через MCP; цвет у них общий. */
  parent?: number;
  /** Пояснение к отметке устаревшего окружения, когда перезапуск недоступен. */
  envNote?: string;
  /** О чём сессия: название разговора, первый и последний запрос (session:context). */
  context?: SessionContext;
  color: string;
  term: Terminal;
  fit: FitAddon;
  stripTab: HTMLElement;
  container: HTMLElement;
  innerTabs: HTMLElement;
  innerPanes: HTMLElement;
  claudeTab: HTMLElement;
  termPane: HTMLElement;
  files: FileTab[];
  activeFile: FileTab | null;
  tree: TreeView;
  /** Полоса кнопок-команд этой сессии (фича 12). */
  command: CommandTarget;
  /** Удалённая сессия: дерево и просмотр читают клоны на хосте, правки и смены ветки нет. */
  remote?: { host: string; roots: string[]; online: boolean; reported: boolean; fs: FsPort };
}

const api = window.cyborg;
const notifier = new WaitNotifier(api);
const mac = isMac(api.platform);
const commandKey = (event: ModifierState): boolean => hasCommandKey(event, mac);
const newSessionShortcut = shortcut(mac, 'Shift', 'N');
const sidebar = byId('sidebar');
const projectSelect = byId<HTMLSelectElement>('project-select');
const treeEl = byId('tree');
bindTree(treeEl, 'Файлы');
const treeTitle = byId('tree-title');
const treeMeta = byId('tree-meta');
const treeBack = byId<HTMLButtonElement>('tree-back');
const sessionList = byId('session-list');
const newSessionButton = byId<HTMLButtonElement>('new-session');
const startMenuButton = byId<HTMLButtonElement>('new-session-more');
newSessionButton.title = `Новая сессия Claude Code (${newSessionShortcut})`;
const sessionsEl = byId('sessions');
const empty = byId('empty');
const repoMenu = byId('repo-menu');
const filePreview = byId('file-preview');
// Без активной сессии дерево показывает репозитории проекта; раскрытие держится за проектом.
const projectTrees = new Map<string, TreeView>();
let preview: Viewer | null = null;
const treeHeader = byId('tree-header');
const historyEl = byId('history');
const sideFiles = byId<HTMLButtonElement>('side-files');
const sideHistory = byId<HTMLButtonElement>('side-history');
const taskSessions = new TaskSessionRegistry<Session>();
const startGuard = new StartGuard();
const commandBars = new CommandBars({
  mac,
  send: (id, data) => api.input(id, data),
  layout: () => requestAnimationFrame(() => active && fitSession(active)),
  openButtons: (request) => void buttonsDialog.open(request),
  workspaceOpen: () => project !== null,
  disableButton: (layer, label) => api.applyButtons({ op: 'disable', place: 'bar', label, layer, disabled: true }).then((reply) => (reply.error ? reply : (void reloadCommands(), reply))),
  menu: (anchor, label, items) => showPickMenu(anchor, label, items.map(([text, run]) => pickItem(text, undefined, run))),
  undoButtons: (id) => api.undoButtons(id).then((reply) => (void reloadCommands(), void reloadLaunchButtons(), void buttonsDialog.refresh(), reply)),
  runAction: (req) => api.runAction(req),
  reveal: (job) => jobNotices.reveal(job),
});
const jobNotices = initJobNotices(byId('action-jobs'), api);
// Действующий набор действий: строится при каждой загрузке кнопок; до первой - только встроенные пункты дерева.
let actionsView: ActionsView = resolveActions({ global: undefined, workspace: undefined, globalActions: undefined, workspaceActions: undefined }, mac);
// Отказ действия дерева: строка под заголовком дерева, гаснет сама, как сообщение у полосы кнопок.
const treeNotice = el('div', 'command-notice warn tree-notice');
treeNotice.setAttribute('role', 'status');
treeNotice.hidden = true;
let treeNoticeTimer: number | undefined;
function sayTree(text: string): void {
  window.clearTimeout(treeNoticeTimer);
  treeNotice.textContent = text;
  treeNotice.hidden = false;
  treeNoticeTimer = window.setTimeout(() => {
    treeNotice.hidden = true;
    treeNotice.textContent = '';
  }, 8000);
}

let state: ProjectsState = { projects: [], lastProjectId: null };
let workspaceFile: string | null = null;
let workspaceName: string | null = null;
let project: Project | null = null;
const sessions: Session[] = [];
const lastSessionOf = new Map<string, Session>();
let active: Session | null = null;
let colorIndex = 0;
let fontSize = loadFontSize();
const treeTickets = new RenderTickets();
// Вывод pty может прийти раньше, чем сессия создана в интерфейсе.
const pendingData = new Map<number, string[]>();

// ---------- проекты ----------

function renderProjectSelect(): void {
  projectSelect.replaceChildren(
    ...state.projects.map((p) => {
      const option = el('option', '', p.name) as HTMLOptionElement;
      option.value = p.id;
      return option;
    }),
  );
  if (!state.projects.length) projectSelect.append(el('option', '', 'Нет проектов'));
  projectSelect.value = project?.id ?? '';
  projectSelect.disabled = !state.projects.length;
}

/** `save: false` - начальный выбор при загрузке: файл воркспейса создаётся действием оператора, а не стартом (ADR-0014 п.3). */
function selectProject(next: Project | null, save = true): void {
  project = next;
  state.lastProjectId = next?.id ?? null;
  if (save) void persist().then(reloadProjectLayer);
  renderProjectSelect();
  document.title = windowTitle(__APP_VERSION__, next?.name ?? null, workspaceName);
  api.projectSelected(!!next);
  for (const s of sessions) s.stripTab.hidden = s.project !== next;
  newSessionButton.disabled = !next?.repos.length;
  startMenuButton.hidden = !next?.hosts?.length;
  startMenuButton.disabled = !next?.repos.length;
  const session = next ? (lastSessionOf.get(next.id) ?? sessions.find((s) => s.project === next)) : undefined;
  if (session) activateSession(session, panel.isOpen);
  else showNoSession();
  panel.setAvailable(hasSources(next));
  updateBackButton(active);
  panel.onProjectChanged();
  statusHub.onProjectChanged();
  passportUi.onProjectChanged();
  if (!historyEl.hidden) void loadHistory();
}

/** Отказ записи не откатывает состояние в памяти: оператор не теряет ввод, но знает, что на диск он не лёг. */
function persist(): Promise<void> {
  if (!workspaceFile) return Promise.resolve();
  return api.saveProjects(state).then(
    () => undefined,
    (error: Error) => {
      alert(`Не удалось сохранить проекты: ${error.message}. Изменения действуют до закрытия приложения, на диск они не записаны.`);
    },
  );
}

// Слой кнопок - файл текущего проекта: после записи выбора его перечитывают полоса, кнопки запуска и окно «Кнопки».
function reloadProjectLayer(): void {
  void reloadCommands();
  void reloadLaunchButtons();
  void buttonsDialog.refresh();
}

const projectDialog = byId<HTMLDialogElement>('project-dialog');
const projectName = byId<HTMLInputElement>('project-name');
const projectDescription = byId<HTMLTextAreaElement>('project-description');
const projectRepos = byId('project-repos');
const projectHosts = byId<HTMLInputElement>('project-hosts');
const projectVoice = byId('project-voice');
const projectVoiceField = byId('project-voice-field');

/** Галочки голосового ввода по хостам из поля «Хосты SSH»; отмеченные переживают правку поля. */
function renderVoiceHosts(checked: string[]): void {
  const hosts = [...new Set(projectHosts.value.split(/[\s,]+/).filter(Boolean))];
  projectVoiceField.hidden = !hosts.length;
  projectVoice.replaceChildren(
    ...hosts.map((host) => {
      const box = document.createElement('input');
      box.type = 'checkbox';
      box.value = host;
      box.checked = checked.includes(host);
      const label = document.createElement('label');
      label.append(box, ` ${host}`);
      return label;
    }),
  );
}

const voiceChecked = (): string[] => [...projectVoice.querySelectorAll<HTMLInputElement>('input:checked')].map((b) => b.value);
projectHosts.addEventListener('input', () => renderVoiceHosts(voiceChecked()));
const projectDelete = byId<HTMLButtonElement>('project-delete');
const sources = initSourcesSection();

document.title = windowTitle(__APP_VERSION__, null, workspaceName);
let draft: Project | null = null;
let editing: Project | null = null;

function editProject(target: Project | null): void {
  editing = target;
  draft = target
    ? { ...target, repos: [...target.repos], trackers: { ...target.trackers }, jira: target.jira && { ...target.jira, projects: [...target.jira.projects] } }
    : { id: crypto.randomUUID(), name: '', description: '', repos: [], trackers: { github: false, gitlab: false } };
  byId('project-dialog-title').textContent = target ? 'Свойства проекта' : 'Новый проект';
  projectName.value = draft.name;
  projectDescription.value = draft.description;
  projectDelete.hidden = !target;
  projectHosts.value = (draft.hosts ?? []).join(' ');
  renderVoiceHosts(draft.voiceHosts ?? []);
  renderDraftRepos();
  sources.open(draft.trackers, draft.jira, draft.repos);
  projectDialog.returnValue = '';
  projectDialog.showModal();
}

// Свой тип данных: строка репозитория не принимается зонами броска пути (acceptsDrop).
const REPO_INDEX_MIME = 'application/x-cyborg-repo-index';

function renderRepoList(container: HTMLElement, repos: string[], setRepos: (next: string[]) => void): void {
  container.replaceChildren(
    ...repos.map((repo, index) => {
      const item = el('li');
      item.append(el('span', 'repo-name', basename(repo)), el('span', 'repo-path', repo));
      item.draggable = repos.length > 1;
      item.title = item.draggable ? 'Перетащите, чтобы изменить порядок' : '';
      item.addEventListener('dragstart', (event) => {
        event.dataTransfer?.setData(REPO_INDEX_MIME, String(index));
        if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move';
        item.classList.add('dragging');
      });
      item.addEventListener('dragend', () => item.classList.remove('dragging'));
      item.addEventListener('dragover', (event) => {
        if (!event.dataTransfer?.types.includes(REPO_INDEX_MIME)) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = 'move';
        item.classList.add('drop-target');
      });
      item.addEventListener('dragleave', () => item.classList.remove('drop-target'));
      item.addEventListener('drop', (event) => {
        const from = Number(event.dataTransfer?.getData(REPO_INDEX_MIME));
        if (!event.dataTransfer?.types.includes(REPO_INDEX_MIME) || !Number.isInteger(from)) return;
        event.preventDefault();
        setRepos(moveItem(repos, from, index));
      });
      const remove = el('button', 'icon-button', '×');
      remove.title = 'Убрать из проекта';
      remove.addEventListener('click', () => setRepos(repos.filter((r) => r !== repo)));
      item.append(remove);
      return item;
    }),
  );
  if (!repos.length) container.append(el('li', 'hint', 'Репозиториев нет'));
}

/** Каталог репозитория из диалога выбора: корень git либо каталог как есть, если оператор подтвердил. */
async function pickRepo(near: string | undefined): Promise<string | null> {
  const dir = await api.pickDir(near);
  if (!dir) return null;
  const root = await api.gitRoot(dir);
  if (!root && !confirm(`${dir} не git-репозиторий: изменений в дереве не будет видно. Добавить всё равно?`)) return null;
  return root ?? dir;
}

function renderDraftRepos(): void {
  const current = draft;
  if (!current) return;
  renderRepoList(projectRepos, current.repos, (next) => {
    current.repos = next;
    renderDraftRepos();
  });
}

byId('project-add-repo').addEventListener('click', async () => {
  if (!draft) return;
  const repo = await pickRepo(draft.repos[0]);
  if (!repo || !draft) return;
  if (!draft.repos.includes(repo)) draft.repos.push(repo);
  renderDraftRepos();
});

projectDialog.addEventListener('close', () => {
  sources.close();
  if (projectDialog.returnValue !== 'save' || !draft) return;
  draft.name = projectName.value.trim();
  draft.description = projectDescription.value.trim();
  const hosts = projectHosts.value.split(/[\s,]+/).filter(Boolean);
  draft.hosts = hosts.length ? [...new Set(hosts)] : undefined;
  const voiceHosts = voiceChecked().filter((h) => hosts.includes(h));
  draft.voiceHosts = voiceHosts.length ? voiceHosts : undefined;
  const read = sources.read();
  draft.trackers = read.trackers;
  draft.jira = read.jira;
  let target = editing;
  if (target) Object.assign(target, draft);
  else state.projects.push((target = draft));
  selectProject(target);
});

projectDelete.addEventListener('click', () => {
  const target = editing;
  if (!target) return;
  const running = sessions.filter((s) => s.project === target);
  const warning = running.length ? ` Его сессии (${running.length}) будут завершены.` : '';
  if (!confirm(`Удалить проект «${target.name}»?${warning} Репозитории на диске не трогаются.`)) return;
  for (const s of running) closeSession(s, true);
  state.projects = state.projects.filter((p) => p !== target);
  projectDialog.close('deleted');
  selectProject(state.projects[0] ?? null);
});

projectSelect.addEventListener('change', () => selectProject(state.projects.find((p) => p.id === projectSelect.value) ?? null));

// ---------- воркспейс ----------

const workspaceDialog = byId<HTMLDialogElement>('workspace-dialog');
const workspaceNameInput = byId<HTMLInputElement>('workspace-name');
const workspaceFileInput = byId<HTMLInputElement>('workspace-file');
const workspaceProjectInput = byId<HTMLInputElement>('workspace-project');
const workspaceReposEl = byId('workspace-repos');
const workspaceError = byId('workspace-error');
const workspaceCreate = byId<HTMLButtonElement>('workspace-create');
let workspaceRepos: string[] = [];
let workspaceHome = '';
let workspaceSep = '/';
let fileField: FileField = initialFileField('');

const workspaceDraft = () => ({ name: workspaceNameInput.value, file: workspaceFileInput.value, projectName: workspaceProjectInput.value, repos: workspaceRepos });

function refreshWorkspaceDialog(): void {
  workspaceCreate.disabled = !canCreateWorkspace(workspaceDraft());
  renderRepoList(workspaceReposEl, workspaceRepos, (next) => {
    workspaceRepos = next;
    refreshWorkspaceDialog();
  });
}

function showWorkspaceError(text: string): void {
  workspaceError.textContent = text;
  workspaceError.hidden = !text;
}

function openWorkspaceDialog(): void {
  if (workspaceDialog.open) return;
  workspaceNameInput.value = '';
  workspaceFileInput.value = '';
  workspaceProjectInput.value = '';
  workspaceRepos = [];
  fileField = initialFileField(workspaceHome);
  showWorkspaceError('');
  refreshWorkspaceDialog();
  workspaceDialog.returnValue = '';
  workspaceDialog.showModal();
}

workspaceNameInput.addEventListener('input', () => {
  fileField = fileAfterName(fileField, workspaceNameInput.value, workspaceSep);
  workspaceFileInput.value = fileField.value;
  refreshWorkspaceDialog();
});
workspaceFileInput.addEventListener('input', () => {
  fileField = fileAfterEdit(fileField, workspaceFileInput.value);
  refreshWorkspaceDialog();
});
workspaceProjectInput.addEventListener('input', refreshWorkspaceDialog);

byId('workspace-pick-dir').addEventListener('click', async () => {
  const current = workspaceFileInput.value;
  const dir = await api.pickWorkspaceDir(current ? current.slice(0, Math.max(current.lastIndexOf('/'), current.lastIndexOf('\\'))) || undefined : workspaceHome);
  if (!dir) return;
  fileField = fileAfterDir({ ...fileField, value: current }, workspaceNameInput.value, dir, workspaceSep);
  workspaceFileInput.value = fileField.value;
  refreshWorkspaceDialog();
});

byId('workspace-add-repo').addEventListener('click', async () => {
  const repo = await pickRepo(workspaceRepos[0]);
  if (!repo) return;
  if (!workspaceRepos.includes(repo)) workspaceRepos.push(repo);
  refreshWorkspaceDialog();
});

byId('workspace-cancel').addEventListener('click', () => workspaceDialog.close('cancel'));

workspaceCreate.addEventListener('click', async () => {
  const draftValue = workspaceDraft();
  if (!canCreateWorkspace(draftValue)) return;
  showWorkspaceError('');
  workspaceCreate.disabled = true;
  const request = {
    name: draftValue.name.trim(),
    file: draftValue.file.trim(),
    project: {
      id: crypto.randomUUID(),
      name: draftValue.projectName.trim(),
      description: '',
      repos: [...workspaceRepos],
      trackers: { github: false, gitlab: false },
    },
  };
  try {
    const reply = await api.createWorkspace(request);
    if (reply.exists) {
      if (confirm(`Файл ${request.file} уже есть и не будет перезаписан. Открыть его?`)) {
        if (await api.openWorkspace(request.file)) workspaceDialog.close('opened');
      }
    } else if (reply.error) showWorkspaceError(reply.error);
    else workspaceDialog.close('created');
  } catch (error) {
    showWorkspaceError((error as Error).message);
  } finally {
    refreshWorkspaceDialog();
  }
});

api.on<void>('menu:create-workspace', openWorkspaceDialog);
api.on<'new' | 'edit'>('menu:project', (kind) => {
  if (!workspaceFile) return;
  if (kind === 'new') editProject(null);
  else if (project) editProject(project);
});

// ---------- сессии ----------

const rootLabel = (s: Session): string => (s.remote ? basename(s.root) : sessionRootLabel({ ...s, repos: s.project.repos }));
const treeRoots = (s: Session): TreeRoot[] =>
  s.remote
    ? s.remote.roots.map((path) => ({ path, label: basename(path), hint: `клон на ${s.remote?.host}` }))
    : sessionTreeRoots({ ...s, repos: s.project.repos });

const sessionTitle = (s: Session): string =>
  s.mr
    ? mrSessionLabel(s.id, s.mr)
    : s.task
      ? sessionLabel(s.id, s.task)
      : s.jira
        ? `CC${s.id} · ${s.jira.key} ${s.jira.summary}`
        : s.remote
          ? `${ccLabel(s)} · ${s.remote.host}${remoteNote(s.remote)}`
          : `${ccLabel(s)} · ${rootLabel(s)}`;

const ccLabel = (s: Session): string => `CC${s.id}${s.parent ? ` ↳${s.parent}` : ''}`;

/** Подсказка дочерних называет родителя: после его выхода она говорит, что он закрыт. */
function descendsFrom(s: Session, ancestor: Session): boolean {
  for (let id = s.parent; id; id = findSession(id)?.parent) if (id === ancestor.id) return true;
  return false;
}

function refreshChildren(parent: number): void {
  for (const child of sessions) if (child.parent === parent) updateSessionLabels(child);
}

function parentNote(s: Session): string {
  if (!s.parent) return '';
  const parent = findSession(s.parent);
  return `Открыта сессией ${parent && !parent.exited ? sessionTitle(parent) : `CC${s.parent} (закрыта)`}`;
}

const remoteNote = (r: NonNullable<Session['remote']>): string => `${r.reported ? ' · итог сдан' : ''}${r.online ? '' : ' · нет связи'}`;

/** Подпись вкладки и шапки дерева: у удалённой - значок и плашка хоста, чтобы её не спутать с локальной (D-33). */
function fillLabel(target: HTMLElement, s: Session, label: string): void {
  if (!s.remote) return void (target.textContent = label);
  target.replaceChildren(el('span', 'remote-mark', '⇄'), `${ccLabel(s)} `, el('span', 'host-chip', s.remote.host), remoteNote(s.remote));
}

/** Из сессии по MR или задаче - обратно к её строке в списке панели; кнопка видна, пока у проекта есть источники. */
function updateBackButton(s: Session | null): void {
  const target = s && panel.isAvailable ? returnTarget(s) : null;
  treeBack.hidden = !target;
  if (!target) return;
  treeBack.textContent = target.label;
  treeBack.title = target.title;
}

treeBack.addEventListener('click', () => {
  const target = active ? returnTarget(active) : null;
  if (target) panel.reveal(target.tab, target.key);
});

function updateSessionLabels(s: Session): void {
  const label = sessionTitle(s);
  const source = s.mr ? mrTooltip(s.mr) : s.task ? taskTooltip(s.task) : s.jira ? `${s.jira.key} ${s.jira.summary}\nСтатус: ${s.jira.status || '—'}` : '';
  const tooltip = [source, contextTooltip(s.context ?? {})].filter(Boolean).join('\n');
  fillLabel(s.stripTab.querySelector('.label') as HTMLElement, s, label);
  s.stripTab.title = [tooltip, parentNote(s), s.envNote, s.cwd].filter(Boolean).join('\n');
  s.stripTab.classList.toggle('exited', s.exited);
  s.stripTab.classList.toggle('remote', !!s.remote);
  s.stripTab.classList.toggle('offline', !!s.remote && !s.remote.online && !s.exited);
  if (s === active) {
    const title = el('span', 'title-text');
    fillLabel(title, s, label);
    treeTitle.replaceChildren(title);
    treeTitle.title = tooltip || label;
    // Шапка обрезает путь слева через direction: rtl; LRM не даёт ведущему «/» уехать в конец.
    treeMeta.textContent = `‎${s.exited ? `завершена · ${s.cwd}` : s.cwd}`;
    updateBackButton(s);
  }
}

/** Пояснение, пока нет проекта с репозиториями; общее для пустой области и панели задач. */
function projectHint(): string[] | null {
  if (!workspaceFile) return ['Воркспейс не открыт.', 'Меню «Воркспейс»: «Создать…» или «Открыть в новом окне…».'];
  if (!state.projects.length) return ['Проектов нет.', 'Меню «Воркспейс» - «Новый проект»: создайте проект и добавьте в него репозитории.'];
  if (!project?.repos.length) return ['В проекте нет репозиториев.', 'Меню «Воркспейс» - «Свойства проекта»: добавьте репозиторий.'];
  return null;
}

function showNoSession(): void {
  active = null;
  api.activeSession(null);
  for (const s of sessions) {
    s.container.classList.remove('active');
    selectTab(s.stripTab, false);
  }
  sidebar.style.removeProperty('--session');
  treeTitle.textContent = project ? project.name : 'Нет проекта';
  treeTitle.title = '';
  treeMeta.textContent = project ? 'нет активной сессии' : '';
  updateBackButton(null);
  treeEl.replaceChildren();
  closePreview();
  const tree = projectTree();
  tree?.setRoots(project!.repos.map((repo) => ({ path: repo, label: basename(repo), hint: 'репозиторий проекта' })));
  void renderProjectTree(false);
  const hint = projectHint();
  const [title, text] = hint ?? ['Сессий пока нет', 'Claude Code запустится в репозитории проекта. Сессий можно открыть несколько, у каждой свой цвет.'];
  const nodes = [el('p', 'empty-title', title), el('p', 'empty-text', text)];
  if (!hint) {
    const start = el('button', 'primary empty-action', 'Новая сессия');
    start.append(el('kbd', '', newSessionShortcut));
    start.addEventListener('click', (event) => {
      // Иначе общий обработчик клика на document тут же закроет открытое меню репозиториев.
      event.stopPropagation();
      toggleSessionMenu(start);
    });
    nodes.push(start);
  }
  empty.replaceChildren(...nodes);
  empty.hidden = false;
}

function projectTree(): TreeView | null {
  const owner = project;
  if (!owner?.repos.length) return null;
  let tree = projectTrees.get(owner.id);
  if (!tree) {
    tree = new TreeView(
      (path, root) => void showPreview(path, root),
      () => void renderProjectTree(false),
      (root, anchor) => void showBranchMenu(root, anchor),
    );
    projectTrees.set(owner.id, tree);
  }
  return tree;
}

async function renderProjectTree(onlyIfChanged: boolean): Promise<void> {
  const tree = active ? null : projectTree();
  if (!tree) return;
  const ticket = treeTickets.take(onlyIfChanged);
  const fragment = await tree.render(onlyIfChanged);
  if (!fragment || !treeTickets.valid(ticket) || active || projectTree() !== tree) return;
  replaceTree(treeEl, fragment);
}

/** Markdown рендерится и правится по кнопке; ссылка документа открывает файл там же, где открылся бы файл из дерева. */
function createViewer(path: string, body: HTMLElement, root: TreeRoot, onDirty: (dirty: boolean) => void = () => {}, remote?: FsPort): Viewer {
  if (remote) return new FileViewer(path, body, remote);
  if (!isMarkdown(path)) return new FileViewer(path, body);
  return new MarkdownViewer(path, body, root.path, {
    saveKey: shortcut(mac, 'S'),
    dirtyChanged: onDirty,
    open: (link) => {
      if (link.kind === 'web') void api.openUrl(link.url);
      else if (link.kind === 'file') openAnywhere(link.path, root, link.line);
    },
  });
}

function openAnywhere(path: string, root: TreeRoot, line?: number): void {
  if (active) openFile(active, path, root, line);
  else void showPreview(path, root, line);
}

function fileHeader(path: string, root: TreeRoot, actions: HTMLElement, remote = false): HTMLElement {
  const rel = path.startsWith(`${root.path}/`) ? path.slice(root.path.length + 1) : path;
  const header = el('div', 'file-header');
  const name = el('span', 'file-name', ` / ${rel}`);
  name.title = path;
  const reveal = el('button', 'file-reveal', 'Открыть в системе');
  reveal.title = 'Открыть файл приложением системы по умолчанию';
  reveal.addEventListener('click', () => void api.openPath(path));
  header.append(el('span', 'file-root', root.label), name, actions);
  if (!remote) header.append(reveal);
  addRunButton<HTMLElement>(path, remote, api, reveal, (label) => el('button', 'file-run', label));
  return header;
}

async function showPreview(path: string, root: TreeRoot, line?: number): Promise<void> {
  closePreview();
  const body = el('div', 'file-body');
  const viewer = createViewer(path, body, root);
  const header = fileHeader(path, root, viewer.actions);
  const close = el('button', 'close', '×');
  close.title = 'Закрыть';
  close.addEventListener('click', () => closePreview());
  header.prepend(close);
  filePreview.replaceChildren(header, body);
  filePreview.classList.add('active');
  empty.hidden = true;
  preview = viewer;
  await viewer.load();
  if (line !== undefined) void viewer.reveal(line);
}

function closePreview(): void {
  preview?.close();
  preview = null;
  filePreview.replaceChildren();
  filePreview.classList.remove('active');
  if (!active) empty.hidden = false;
}

function activateSession(s: Session, keepPanel = false): void {
  if (!keepPanel) panel.close();
  const same = s === active;
  closePreview();
  active = s;
  api.activeSession(s.id);
  lastSessionOf.set(s.project.id, s);
  if (document.hasFocus()) notifier.dismiss(s.id);
  for (const other of sessions) {
    other.container.classList.toggle('active', other === s);
    selectTab(other.stripTab, other === s);
  }
  // Полоса прокручивается: при десятке сессий активная вкладка (новая, «К сессии», уведомление) была бы за краем.
  s.stripTab.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  empty.hidden = true;
  sidebar.style.setProperty('--session', s.color);
  updateSessionLabels(s);
  s.tree.setRoots(treeRoots(s));
  // Своё дерево заменится готовым целиком; очистка нужна только против чужого, иначе дерево мигает до ответа git status.
  if (!same) treeEl.replaceChildren();
  void renderTree(s, false);
  showInner(s, s.activeFile);
}

function showInner(s: Session, file: FileTab | null): void {
  s.activeFile = file;
  selectTab(s.claudeTab, !file);
  s.termPane.classList.toggle('active', !file);
  for (const f of s.files) {
    selectTab(f.tab, f === file);
    f.pane.classList.toggle('active', f === file);
  }
  if (file) void file.viewer.load();
  else
    requestAnimationFrame(() => {
      fitSession(s);
      s.term.focus();
    });
}

async function renderTree(s: Session, onlyIfChanged: boolean): Promise<void> {
  if (s !== active) return;
  // Завершившуюся удалённую сессию главный процесс уже забыл: опрос хоста давал бы только ошибки «Сессия не удалённая».
  if (s.remote && s.exited) {
    treeTickets.take(false);
    return void treeEl.replaceChildren(el('div', 'menu-title', `Сессия на ${s.remote.host} завершена: её файлы больше недоступны`));
  }
  const ticket = treeTickets.take(onlyIfChanged);
  const fragment = await s.tree.render(onlyIfChanged);
  if (!fragment || !treeTickets.valid(ticket) || s !== active) return;
  replaceTree(treeEl, fragment);
}

function fitSession(s: Session): void {
  if (s !== active || s.activeFile) return;
  s.fit.fit();
  api.resize(s.id, s.term.cols, s.term.rows);
}

function makeTab(className: string, label: string, onClose?: () => void): HTMLElement {
  const tab = markTab(el('div', `tab ${className}`));
  tab.append(el('span', 'icon'), el('span', 'label', label));
  if (onClose) {
    const close = el('button', 'close', '×');
    close.title = 'Закрыть';
    close.addEventListener('click', (event) => {
      event.stopPropagation();
      onClose();
    });
    tab.append(close);
    // Без preventDefault средняя кнопка включает автопрокрутку Chromium.
    tab.addEventListener('mousedown', (event) => {
      if (event.button === 1) event.preventDefault();
    });
    tab.addEventListener('auxclick', (event) => {
      if (event.button !== 1) return;
      event.preventDefault();
      onClose();
    });
  }
  return tab;
}

const linkOpeners: LinkOpeners = { openPath: (path) => void api.openPath(path), openUrl: (url) => void api.openUrl(url) };

let lastUserAt = -Infinity;
for (const type of ['keydown', 'pointerup'] as const) window.addEventListener(type, () => (lastUserAt = performance.now()), true);
// На Linux средняя кнопка над вкладкой или кнопкой вставляла бы выделение X11 в терминал с фокусом.
window.addEventListener(
  'mouseup',
  (event) => {
    if (event.button !== 1) return;
    if (event.target instanceof Element && event.target.closest('input, textarea, [contenteditable], .xterm, .monaco-editor')) return;
    event.preventDefault();
  },
  true,
);
/** Последнее нажатие пробела человеком в терминале вкладки: без него процесс хоста запись не начнёт. */
let lastSpace = { id: -1, at: -Infinity };
const SPACE_FRESH_MS = 2_000;

const sideTaps = new WeakMap<Terminal, { tap: ShiftTap; app: AppSelection }>();
const sideDialogs = new WeakMap<Session, SideDialog>();

const SIDE_NOT_COPIED = 'Claude Code не передал выделенное, а в буфере обмена прежний текст - его не отправляю. Выделите заново и нажмите Shift.';

function sideDialog(id: number): SideDialog | undefined {
  const s = findSession(id);
  if (!s) return undefined;
  let dialog = sideDialogs.get(s);
  if (!dialog) {
    dialog = new SideDialog(s.termPane, {
      ask: (prompt, askId) => api.sideAsk(s.id, prompt, askId),
      cancel: (askId) => api.sideCancel(s.id, askId),
      open: (link) => {
        if (link.kind === 'web') void api.openUrl(link.url);
        else if (link.kind === 'file') linkOpeners.openPath(link.path);
      },
      root: s.cwd,
      focusTerminal: () => s.term.focus(),
    });
    sideDialogs.set(s, dialog);
  }
  return dialog;
}

/** Выделение в терминале и отдельное нажатие Shift: окно с ответом форка сессии по этому фрагменту. */
function openSideQuestion(id: number, fragment: string): void {
  if (fragment.trim()) sideDialog(id)?.start(fragment);
}

function createTerminal(id: number, paste?: RemotePaste): Terminal {
  const term = new Terminal({
    fontFamily: terminalStack(loadFamily('terminal')),
    fontSize,
    scrollback: 10000,
    // Claude Code сам рисует выделение фоном ANSI blue, не меняя цвет текста - без поправки текст сливается с фоном.
    minimumContrastRatio: 4.5,
    theme: terminalTheme(),
    linkHandler: osc8Handler(linkOpeners),
  });
  term.registerLinkProvider(termLinkProvider(term, linkOpeners));
  // Claude без дисплея (на хосте по SSH) копирует выделение только через OSC 52; чтение буфера программе не даётся.
  const sideTap = new ShiftTap();
  const sideApp = new AppSelection();
  sideTaps.set(term, { tap: sideTap, app: sideApp });
  term.parser.registerOscHandler(52, (data) => {
    const focused = document.hasFocus() && !!term.textarea && document.activeElement === term.textarea;
    const text = osc52Allowed(focused, performance.now(), lastUserAt) ? osc52Text(data) : undefined;
    if (text !== undefined) {
      sideApp.copied(text, performance.now());
      paste?.copied();
      void navigator.clipboard.writeText(text).catch(() => undefined);
    }
    return true;
  });
  term.onData((data) => {
    // Прерывание хода Stop-хук не шлёт; ложное снятие (Esc закрыл подсказку) вернёт следующий PostToolUse.
    if (data === '\x1b' || data === '\x03') findSession(id)?.stripTab.classList.remove('busy');
    api.input(id, data);
  });
  term.attachCustomKeyEventHandler((event) => {
    const now = performance.now();
    if (event.type === 'keydown') sideApp.key(event.key);
    if (sideTap.key(event, now, term.hasSelection() || sideApp.live(now))) {
      if (term.hasSelection()) openSideQuestion(id, term.getSelection());
      else {
        const copied = sideApp.copiedText(now);
        if (copied !== undefined) openSideQuestion(id, copied);
        else
          void navigator.clipboard.readText().then(
            (text) => {
              if (sideApp.fresh(text)) return openSideQuestion(id, text);
              // Тот же текст выделен повторно - буфер не сменился, но он и есть фрагмент открытой переписки.
              const dialog = sideDialog(id);
              if (dialog && !dialog.resume(text)) dialog.notice(SIDE_NOT_COPIED);
            },
            () => undefined,
          );
      }
    }
    // Claude Code понимает ESC+CR как перевод строки; keypress гасится, иначе xterm шлёт по нему свой \r и промпт уходит.
    if (event.key === 'Enter' && event.shiftKey && !event.ctrlKey && !event.altKey) {
      if (event.type === 'keydown') api.input(id, '\x1b\r');
      return false;
    }
    if (event.type !== 'keydown') return true;
    paste?.reset();
    if (event.code === 'Space' && !event.ctrlKey && !event.metaKey && !event.altKey) lastSpace = { id, at: performance.now() };
    // На macOS Cmd+C/V выполняют пункты меню Electron (Copy/Paste): xterm копирует выделение и принимает вставку сам.
    if (!mac && isClipboardKey(event, 'KeyC')) {
      const selection = term.getSelection();
      if (selection) void navigator.clipboard.writeText(selection);
      return false;
    }
    if (!mac && isClipboardKey(event, 'KeyV')) {
      void navigator.clipboard.readText().then((text) => term.paste(text));
      return false;
    }
    return true;
  });
  return term;
}

function bindRemotePaste(term: Terminal, host: HTMLElement, paste: RemotePaste): void {
  host.addEventListener('mousedown', (event) => event.button === 0 && paste.reset(), true);
  host.addEventListener('contextmenu', () => {
    if (!paste.rightClick(term.modes.mouseTrackingMode !== 'none')) return;
    void navigator.clipboard
      .readText()
      .then((text) => text && term.paste(text))
      .catch(() => undefined);
  });
}

type TrackerStart = { task: Task; button?: string } | { mr: Mr; intent: MrIntent } | { mr: Mr; button: string } | { jira: JiraIssue; button?: string };
/** handoff - задача, переданная другой сессией через MCP Cyborg: её текст держит главный процесс. */
type StartFrom =
  | TrackerStart
  | { handoff: string; parent?: Session; task?: Task; mr?: Mr; jira?: JiraIssue }
  | { passport: { kind: 'probe' } | { kind: 'fix'; capability: string } }
  | { action: { label: string; row: RowRef } };

const refOf = (x: MrRef): MrRef => ({ kind: x.kind, host: x.host, path: x.path, number: x.number });

async function newSession(repo: string, start?: TrackerStart): Promise<void> {
  const owner = project;
  if (!owner) return;
  const key = start && ('task' in start ? start.task.key : 'mr' in start ? start.mr.key : `jira:${start.jira.key}`);
  // Ключ держится до появления сессии в taskSessions: двойной клик «Начать» не создаст вторую.
  if (key) {
    if (!startGuard.begin(owner.id, key)) return;
  }
  try {
    await createSessionView(owner, repo, start);
  } catch (error) {
    // Сессия не стартовала (например, негодный промпт кнопки в файле воркспейса): причина названа, а не потеряна в консоли.
    alert(ipcErrorText(error));
  } finally {
    if (key) startGuard.end(owner.id, key);
  }
}

async function createSessionView(owner: Project, repo: string, start?: StartFrom, resume?: string, remote?: RemoteInfo, opener?: Session): Promise<void> {
  const addDirs = owner.repos.filter((r) => r !== repo);
  // До запуска: продолженная сессия допишет в журнал записи с каталогом запуска.
  const cwd = remote ? remote.cwd : resume ? ((await api.resumeCwd(owner.id, repo, resume).catch(() => null)) ?? repo) : repo;
  // В канал идут только ссылка и намерение: название, ветки и автор в первое сообщение не попадают.
  const id = remote
    ? remote.id
    : resume
    ? await api.resumeSession(owner.id, repo, addDirs, resume, opener?.id)
    : await api.createSession(
        owner.id,
        repo,
        addDirs,
        start &&
          ('passport' in start
            ? { passport: start.passport }
            : 'action' in start
            ? { action: start.action }
            : 'handoff' in start
            ? { handoff: start.handoff }
            : 'task' in start
              ? { task: refOf(start.task), ...(start.button ? { button: start.button } : {}) }
              : 'mr' in start
                ? 'button' in start
                  ? { mr: refOf(start.mr), button: start.button }
                  : { mr: refOf(start.mr), intent: start.intent }
                : { jira: { key: start.jira.key }, ...(start.button ? { button: start.button } : {}) }),
      );
  const root = remote ? remote.cwd : ((await api.gitRoot(cwd)) ?? repo);
  const parent = start && 'handoff' in start ? start.parent : opener;
  const color = parent?.color ?? sessionColor(colorIndex++);
  const paste = remote ? new RemotePaste() : undefined;
  const term = createTerminal(id, paste);
  const fit = new FitAddon();
  term.loadAddon(fit);

  const container = el('div', 'workspace-pane');
  container.style.setProperty('--session', color);
  const innerTabs = el('nav', 'inner-tabs');
  bindTablist(innerTabs, 'Вкладки сессии');
  bindTabDrag(innerTabs, (from, to) => {
    session.files = moveItem(
      session.files,
      session.files.findIndex((f) => f.tab === from),
      session.files.findIndex((f) => f.tab === to),
    );
    innerTabs.append(...session.files.map((f) => f.tab));
  });
  const innerPanes = el('div', 'inner-panes');
  const termPane = el('div', 'pane terminal');
  const host = el('div', 'term-host');
  termPane.append(host);
  if (paste) bindRemotePaste(term, host, paste);
  innerPanes.append(termPane);
  if (start && 'task' in start && start.task) container.append(taskHeader(start.task, () => requestAnimationFrame(() => fitSession(session))));
  container.append(innerTabs, innerPanes);
  sessionsEl.append(container);
  term.open(host);
  host.addEventListener(
    'mousedown',
    (event) => {
      const side = sideTaps.get(term);
      if (!side) return;
      side.tap.pointer();
      const down = side.app.pointerDown(event.clientX, event.clientY);
      // Выделять сама программа может, только когда ведёт мышь; иначе выделяет xterm и буфер не нужен.
      if (term.modes.mouseTrackingMode === 'none') return;
      void navigator.clipboard.readText().then(
        (text) => side.app.baseline(down, text),
        () => side.app.baseline(down, null),
      );
    },
    true,
  );
  host.addEventListener('mouseup', (event) => sideTaps.get(term)?.app.pointerUp(event.clientX, event.clientY, performance.now(), term.hasSelection()), true);
  for (const note of remote?.notes ?? []) term.write(`\x1b[2mCyborg: ${note}\x1b[0m\r\n`);

  const stripTab = makeTab('session', '', () => closeSession(session, false));
  stripTab.draggable = true;
  stripTab.style.setProperty('--session', color);
  const claudeTab = makeTab('claude', 'Claude');
  innerTabs.append(claudeTab);

  const session: Session = {
    id,
    project: owner,
    repo,
    cwd,
    root,
    exited: false,
    remote: remote && { host: remote.host, roots: remote.roots, online: true, reported: remote.reported === true, fs: remoteFs(id) },
    task: start && 'task' in start ? start.task : undefined,
    mr: start && 'mr' in start ? start.mr : undefined,
    jira: start && 'jira' in start ? start.jira : undefined,
    parent: parent?.id,
    color,
    term,
    fit,
    stripTab,
    container,
    innerTabs,
    innerPanes,
    claudeTab,
    termPane,
    files: [],
    activeFile: null,
    tree: new TreeView(
      (path, treeRoot) => openFile(session, path, treeRoot),
      () => void renderTree(session, false),
      undefined,
      remote ? remoteFs(id) : localFs,
    ),
    command: {
      id,
      isExited: () => session.exited,
      values: (needs) => commandValues(session, needs),
      focus: () => session.term.focus(),
    },
  };
  container.append(commandBars.attach(session.command));
  stripTab.addEventListener('click', () => activateSession(session));
  claudeTab.addEventListener('click', () => showInner(session, null));
  bindPathDrop(session, termPane);
  bindPathDrop(session, claudeTab);
  const slot = parent ? childSlot(sessions, parent, (s) => descendsFrom(s, parent)) : sessions.length;
  sessionList.insertBefore(stripTab, sessions[slot]?.stripTab ?? null);
  sessions.splice(slot, 0, session);
  taskSessions.add(session);
  updateSessionLabels(session);
  if (remote?.size) term.resize(remote.size.cols, remote.size.rows);
  for (const chunk of pendingData.get(id) ?? []) term.write(chunk);
  pendingData.delete(id);
  // Невидимая сессия не получает fit до активации: pty стартует 120x40, а xterm скрыт и остаётся 80x24, поэтому размеры выравниваются сразу.
  const alignHidden = (): void => api.resize(id, term.cols, term.rows);
  if (project !== owner) {
    stripTab.hidden = true;
    alignHidden();
  } else if (start && !('passport' in start) && (panel.isOpen || 'handoff' in start)) {
    // Начатая из открытой панели сессия не уводит с панели, переданная другой сессией - от неё: человек переключается сам.
    if (!active) activateSession(session, true);
    else alignHidden();
    if (panel.isOpen) panel.repaint();
  } else activateSession(session);
}

/** PR/MR сессии: из которого она начата, иначе открытый PR/MR ветки сессии среди всех PR/MR проекта (свой приоритетнее чужого). */
async function prOfSession(s: Session, branch: string | null): Promise<string> {
  if (s.mr) return s.mr.url;
  if (s.remote) throw new Error('PR удалённой сессии Cyborg не ищет: репозитории на хосте не входят в локальные трекеры');
  if (!branch) throw new Error('у сессии нет ветки git');
  const list = await api.listMrs(s.project.id, 'all', [], false);
  if (list.error) throw new Error(`не удалось получить PR/MR: ${list.error}`);
  if (!list.enabled.github && !list.enabled.gitlab) throw new Error('в проекте не включены GitHub и GitLab: PR/MR не найти');
  const picked = pickPr(list.mrs, branch, s.repo);
  if ('reason' in picked) throw new Error(picked.reason);
  return picked.url;
}

/** Подстановки кнопок-команд (FR-12003): ветка - git сессии сейчас, PR - начальный либо найденный по ветке, задача - из которой начата сессия. */
async function commandValues(s: Session, needs: Placeholder[]): Promise<PlaceholderValues> {
  const values: PlaceholderValues = {};
  const branch = needs.includes('branch') || needs.includes('pr') ? await (s.remote?.fs ?? localFs).branch(s.root) : null;
  if (needs.includes('branch')) values.branch = branch;
  if (needs.includes('task')) values.task = s.jira ? s.jira.key : (s.task?.url ?? null);
  if (needs.includes('pr')) values.pr = await prOfSession(s, branch);
  return values;
}

/** Зона броска пути: терминал и вкладка Claude. Файл ОС и строка дерева вставляются через term.paste, как вставка с клавиатуры. */
function bindPathDrop(s: Session, target: HTMLElement): void {
  target.addEventListener('dragover', (event) => {
    if (s.exited || !event.dataTransfer || !acceptsDrop(event.dataTransfer.types)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
  });
  target.addEventListener('drop', (event) => {
    if (!event.dataTransfer || !acceptsDrop(event.dataTransfer.types)) return;
    event.preventDefault();
    dropIntoSession(s, event.dataTransfer, api.pathForFile, () => showInner(s, null));
  });
}

// Без отмены dragover/drop Electron уводит окно на file:// при броске файла ОС мимо зон.
document.addEventListener('dragover', (event) => {
  if (!event.dataTransfer || !acceptsDrop(event.dataTransfer.types) || event.defaultPrevented) return;
  event.preventDefault();
  event.dataTransfer.dropEffect = 'none';
});
document.addEventListener('drop', (event) => {
  if (event.dataTransfer && acceptsDrop(event.dataTransfer.types)) event.preventDefault();
});

function closeSession(s: Session, force: boolean): void {
  if (s.remote && !s.exited && !force) {
    if (!s.remote.online) return void alert(`Нет связи с ${s.remote.host}: закрыть сессию можно после переподключения.`);
    if (!confirm(`Завершить удалённую сессию на ${s.remote.host} и убрать её клоны? Клоны с незапушенной работой останутся на хосте.`)) return;
  } else if (!s.exited && !force && !confirm('Сессия Claude Code ещё работает. Завершить её?')) return;
  if (!s.exited) api.kill(s.id);
  api.release(s.id);
  notifier.dismiss(s.id);
  commandBars.detach(s.command);
  output.drop(s);
  s.term.dispose();
  for (const f of s.files) f.viewer.close();
  s.stripTab.remove();
  s.container.remove();
  // sessions идёт в порядке полосы: после закрытия выбирается сосед справа, у последней - слева, а не первая вкладка проекта.
  const peers = sessions.filter((x) => x.project === s.project);
  sessions.splice(sessions.indexOf(s), 1);
  refreshChildren(s.id);
  if (lastSessionOf.get(s.project.id) === s) lastSessionOf.delete(s.project.id);
  taskSessions.remove(s);
  if (active === s) {
    const next = neighborAfterClose(peers, s) ?? sessions.find((x) => x.project === project);
    if (next) activateSession(next, panel.isOpen);
    else showNoSession();
  }
  panel.repaint();
}

function openFile(s: Session, path: string, root: TreeRoot, line?: number): void {
  const existing = s.files.find((f) => f.viewer.path === path);
  if (existing) {
    showInner(s, existing);
    // Панель файла только что показана: редактору нужен кадр, чтобы взять размер, прежде чем прокручивать.
    if (line !== undefined) requestAnimationFrame(() => void existing.viewer.reveal(line));
    return;
  }
  const pane = el('div', 'pane file');
  const body = el('div', 'file-body');
  const file: FileTab = { viewer: null as unknown as Viewer, rootLabel: root.label, tab: null as unknown as HTMLElement, pane };
  file.viewer = createViewer(path, body, root, (dirty) => file.tab.classList.toggle('dirty', dirty), s.remote?.fs);
  pane.append(fileHeader(path, root, file.viewer.actions, !!s.remote), body);
  s.innerPanes.append(pane);
  file.tab = makeTab('file', basename(path), () => closeFile(s, file));
  file.tab.title = path;
  file.tab.draggable = true;
  file.tab.addEventListener('click', () => showInner(s, file));
  s.innerTabs.append(file.tab);
  s.files.push(file);
  labelFiles(s);
  showInner(s, file);
  if (line !== undefined) requestAnimationFrame(() => void file.viewer.reveal(line));
}

function labelFiles(s: Session): void {
  for (const file of s.files) {
    const name = basename(file.viewer.path);
    const clash = s.files.some((other) => other !== file && basename(other.viewer.path) === name);
    file.tab.querySelector('.label')!.textContent = clash ? `${name} · ${file.rootLabel}` : name;
  }
}

function closeFile(s: Session, file: FileTab): void {
  const index = s.files.indexOf(file);
  file.viewer.close();
  file.tab.remove();
  file.pane.remove();
  s.files.splice(index, 1);
  labelFiles(s);
  if (s.activeFile === file) showInner(s, s.files[Math.min(index, s.files.length - 1)] ?? null);
}

function findSession(id: number): Session | undefined {
  return sessions.find((s) => s.id === id);
}

const output = new OutputGate<Session>({
  focused: () => document.hasFocus(),
  write: (s, data) => s.term.write(data),
  setTimer: (fn, ms) => window.setTimeout(fn, ms),
});

api.on<{ id: number; data: string }>('session:data', ({ id, data }) => {
  const session = findSession(id);
  if (session) output.push(session, data);
  else pendingData.set(id, [...(pendingData.get(id) ?? []), data]);
});

api.on<{ id: number; cwd: string }>('session:cwd', async ({ id, cwd }) => {
  const session = findSession(id);
  if (!session) return;
  session.cwd = cwd;
  const remoteRoots = session.remote?.roots;
  const root = remoteRoots ? (remoteRoots.find((r) => cwd === r || cwd.startsWith(`${r}/`)) ?? session.root) : ((await api.gitRoot(cwd)) ?? cwd);
  const rootChanged = root !== session.root;
  session.root = root;
  updateSessionLabels(session);
  if (rootChanged && session === active) {
    session.tree.setRoots(treeRoots(session));
    void renderTree(session, false);
  }
});

let refreshTimer: number | undefined;
api.on<{ id: number; event?: string }>('session:activity', ({ id, event }) => {
  if (event === 'UserPromptSubmit') {
    notifier.dismiss(id);
    // Запрос человека делает прежние предложения модели неактуальными.
    const asked = findSession(id);
    if (asked) commandBars.suggest(asked.command, []);
  }
  if (event === 'UserPromptSubmit' || event === 'PermissionAnswered' || event === 'PostToolUse' || event === 'PostToolUseFailure') findSession(id)?.stripTab.classList.add('busy');
  if (active?.id !== id) return;
  const session = active;
  clearTimeout(refreshTimer);
  refreshTimer = window.setTimeout(() => void renderTree(session, false), 250);
});

api.on<{ id: number } & SessionContext>('session:context', ({ id, ...context }) => {
  const session = findSession(id);
  if (!session) return;
  session.context = context;
  updateSessionLabels(session);
});

api.on<{ id: number; buttons: CommandButton[] }>('session:suggest', ({ id, buttons }) => {
  const session = findSession(id);
  if (session) commandBars.suggest(session.command, buttons);
});

api.on<{ id: number; reason: string }>('session:waiting', ({ id, reason }) => {
  const session = findSession(id);
  session?.stripTab.classList.remove('busy');
  if (session) notifier.waiting(id, `${sessionTitle(session)} · ${session.project.name}`, reason, session === active && document.hasFocus());
});

api.on<{ hid: string; from?: number; project?: string; repo: string; host?: string; start?: { mr: Mr } | { task: Task } | { jira: JiraIssue } }>('session:handoff', ({ hid, from, project: projectId, repo, host, start }) => {
  const caller = from === undefined ? undefined : findSession(from);
  // Проект ищется по передавшей сессии: её вкладка уже в своём проекте, а главный процесс проектов сессий не знает.
  if (from !== undefined && !caller) return api.handoffFailed(hid, 'вкладка передавшей сессии не найдена');
  const owner = caller?.project ?? state.projects.find((p) => p.id === projectId);
  if (!owner) return api.handoffFailed(hid, 'проект не найден');
  if (!owner.repos.includes(repo)) return api.handoffFailed(hid, `каталог ${repo} больше не входит в проект ${owner.name}`);
  if (host) {
    // Ошибку создания главный процесс уже вернул вызвавшей модели через reject передачи.
    api
      .createRemoteSession({ projectId: owner.id, handoff: hid, repo })
      .then((info) => createSessionView(owner, repo, { handoff: hid, parent: caller }, undefined, info))
      .catch(() => undefined);
    return;
  }
  createSessionView(owner, repo, { handoff: hid, parent: caller, ...start }).catch((error) => api.handoffFailed(hid, ipcErrorText(error)));
});

api.on<{ id: number }>('session:close', ({ id }) => {
  const session = findSession(id);
  if (session) closeSession(session, true);
  else {
    api.kill(id);
    api.release(id);
  }
});

api.on<{ id: number }>('session:reveal', ({ id }) => {
  const session = findSession(id);
  if (!session) return;
  // Иначе выбор проекта сначала открыл бы его последнюю сессию и погасил её уведомление, которого человек не видел.
  lastSessionOf.set(session.project.id, session);
  if (session.project !== project) selectProject(session.project);
  else activateSession(session, panel.isOpen);
});

window.addEventListener('focus', () => {
  output.flushAll();
  if (active) notifier.dismiss(active.id);
  pollTree();
});

initMic(api, {
  refuse: (id) => {
    if (!document.hasFocus()) return 'окно Cyborg не в фокусе';
    if (active?.id !== id || !active.remote) return 'вкладка этой сессии в Cyborg не активна';
    if (lastSpace.id !== id || performance.now() - lastSpace.at > SPACE_FRESH_MS) return 'запись начинается только по пробелу, нажатому человеком в терминале этой вкладки';
    return null;
  },
  recording: (id, on) => findSession(id)?.stripTab.classList.toggle('mic', on),
  keep: (id) => active?.id === id,
});

api.on<{ host: string; online: boolean }>('remote:link', ({ host, online }) => {
  for (const s of sessions) {
    if (s.remote?.host !== host) continue;
    s.remote.online = online;
    updateSessionLabels(s);
  }
});

api.on<{ id: number; reported: boolean }>('remote:state', ({ id, reported }) => {
  const session = findSession(id);
  if (!session?.remote) return;
  session.remote.reported = reported;
  updateSessionLabels(session);
});

api.on<{ id: number; title: string; body: string }>('remote:report', ({ id, title, body }) => {
  const session = findSession(id);
  notifier.report(id, `${title}${session ? ` · ${session.project.name}` : ''}`, body, !!session && session === active && document.hasFocus());
});

api.on<{ id: number; exitCode: number }>('session:exit', ({ id, exitCode }) => {
  const session = findSession(id);
  if (!session) return;
  session.exited = true;
  commandBars.refresh(session.command);
  session.stripTab.classList.remove('busy');
  notifier.dismiss(id);
  output.flush(session);
  session.term.write(`\r\n\x1b[2m[сессия завершена, код ${exitCode}]\x1b[0m\r\n`);
  updateSessionLabels(session);
  refreshChildren(id);
  if (session.remote) void renderTree(session, false);
});

// Правки вне хуков (руками, другим процессом) подхватываются опросом git status; окно без фокуса не опрашивает, возврат фокуса опрашивает сразу.
function pollTree(): void {
  if (document.hidden || !document.hasFocus()) return;
  if (active) void renderTree(active, true);
  else {
    void renderProjectTree(true);
    if (preview) void preview.load();
  }
}
setInterval(pollTree, 5000);

// ---------- запуск сессии ----------

/** Меню выбора закрыто Escape либо выбором: фокус возвращается на кнопку, которая его открыла. */
let menuOpener: HTMLElement | null = null;

function closeRepoMenu(restoreFocus: boolean): void {
  const hadFocus = repoMenu.contains(document.activeElement);
  repoMenu.hidden = true;
  if (restoreFocus && hadFocus && menuOpener?.isConnected) menuOpener.focus();
  menuOpener = null;
}

function openRepoMenu(anchor: HTMLElement, label: string, focus: 'first' | 'none'): void {
  const rect = anchor.getBoundingClientRect();
  repoMenu.setAttribute('role', 'menu');
  repoMenu.setAttribute('aria-label', label);
  menuOpener = anchor;
  repoMenu.style.top = `${rect.bottom + 2}px`;
  repoMenu.hidden = false;
  // Якорь у нижнего края окна (полоса): снизу не помещается - над якорем.
  const height = repoMenu.getBoundingClientRect().height;
  if (rect.bottom + 2 + height > window.innerHeight) repoMenu.style.top = `${Math.max(0, rect.top - 2 - height)}px`;
  rove(repoMenu, '.menu-item');
  if (focus === 'first') repoMenu.querySelector<HTMLElement>('.menu-item')?.focus();
}

function showRepoMenu(repos: string[], anchor: HTMLElement, title: string, onPick: (repo: string) => void): void {
  showPickMenu(anchor, title, [el('div', 'menu-title', title), ...repos.map((repo) => pickItem(basename(repo), repo, () => onPick(repo)))]);
}

function pickItem(name: string, detail: string | undefined, onPick: () => void): HTMLElement {
  const item = asMenuItem(el('div', 'menu-item'));
  item.append(el('span', 'repo-name', name));
  if (detail) item.append(el('span', 'repo-path', detail));
  item.addEventListener('click', (event) => {
    // Выбор может открыть следующее меню: клик, дошедший до document, закрыл бы его сразу.
    event.stopPropagation();
    closeRepoMenu(true);
    onPick();
  });
  return item;
}

function showPickMenu(anchor: HTMLElement, label: string, children: HTMLElement[]): void {
  repoMenu.replaceChildren(...children);
  const rect = anchor.getBoundingClientRect();
  repoMenu.style.left = '';
  repoMenu.style.right = `${window.innerWidth - rect.right}px`;
  openRepoMenu(anchor, label, 'first');
}

async function showBranchMenu(root: TreeRoot, anchor: HTMLElement): Promise<void> {
  const { current, local, remote } = await api.gitBranches(root.path);
  const filter = document.createElement('input');
  filter.className = 'menu-filter';
  filter.placeholder = 'Найти ветку';
  const error = el('div', 'tasks-error');
  error.hidden = true;
  const list = el('div', 'branch-list');
  const all = [...local.map((name) => ({ name, remote: false })), ...remote.map((name) => ({ name, remote: true }))];
  let shown = all;
  const pick = async (name: string): Promise<void> => {
    if (name === current) return;
    const res = await api.gitSwitch(root.path, name);
    if (res.error) {
      error.textContent = `Ветка не сменилась: ${res.error}`;
      error.hidden = false;
      return;
    }
    closeRepoMenu(true);
    void renderProjectTree(false);
  };
  const draw = (): void => {
    const query = filter.value.trim().toLowerCase();
    shown = all.filter((b) => b.name.toLowerCase().includes(query));
    list.replaceChildren(
      ...shown.slice(0, 200).map(({ name, remote: fromRemote }) => {
        const item = asMenuItem(el('div', `menu-item branch-item${name === current ? ' current' : ''}`), 'menuitemradio');
        item.setAttribute('aria-checked', String(name === current));
        item.append(el('span', '', `${name === current ? '✓ ' : ''}${name}`));
        if (fromRemote) item.append(el('span', 'repo-path', 'только на сервере'));
        item.addEventListener('click', () => void pick(name));
        return item;
      }),
    );
    if (!shown.length) list.append(el('div', 'menu-title', 'Нет веток'));
    rove(list, '.menu-item');
  };
  filter.addEventListener('input', draw);
  filter.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && shown[0]) void pick(shown[0].name);
  });
  draw();
  repoMenu.replaceChildren(el('div', 'menu-title', `Ветка ${root.label}`), filter, error, list);
  const rect = anchor.getBoundingClientRect();
  repoMenu.style.right = '';
  repoMenu.style.left = `${rect.left}px`;
  openRepoMenu(anchor, `Ветка ${root.label}`, 'none');
  filter.focus();
}

/** Кнопка «Новая сессия» (в полосе или на пустом экране): повторное нажатие при открытом меню закрывает его. */
function toggleSessionMenu(anchor: HTMLElement): void {
  if (repoMenu.hidden) requestSession(anchor);
  else closeRepoMenu(true);
}

function requestSession(anchor: HTMLElement = newSessionButton): void {
  const repos = project?.repos ?? [];
  if (repos.length === 1) {
    void newSession(repos[0]);
    return;
  }
  if (!repos.length) return;
  showRepoMenu(repos, anchor, 'Где запустить Claude Code', (repo) => void newSession(repo));
}

// ---------- прошлые сессии ----------

/** Запрос отбора «Сессий» живёт до закрытия приложения: перезагрузка списка его не сбрасывает. */
let historyQuery = '';
const HISTORY_ROW = '.history-item:not([hidden])';

function renderHistory(owner: Project, entries: HistoryEntry[] | string, note = ''): void {
  const typing = document.activeElement?.classList.contains('history-filter') ?? false;
  historyEl.classList.remove('selecting');
  const noteEl = note ? [el('div', 'history-note', note)] : [];
  if (typeof entries === 'string') {
    historyEl.replaceChildren(el('div', 'menu-title', entries), ...noteEl);
    return;
  }
  const all = historyOrder(entries);
  const keyOf = (entry: HistoryEntry): string => `${entry.host ?? ''}\n${entry.repo}\n${entry.id}`;
  const toggleFavorite = (entry: HistoryEntry): void => {
    const on = !entry.favorite;
    api
      .favoriteHistory(owner.id, entry.id, on)
      .then(() => {
        if (project !== owner) return;
        const next = all.filter((e) => rows.has(keyOf(e))).map((e) => (e === entry ? { ...e, favorite: on } : e));
        renderHistory(owner, next, note);
        historyEl.querySelector<HTMLElement>(`.history-item[data-key="${CSS.escape(keyOf(entry))}"]`)?.focus();
      })
      .catch((err) => alert(ipcErrorText(err)));
  };
  // Спящая удалённая сессия убирается с клонами на хосте; отказ уборки (незапушенная работа) - окном.
  const removeEntry = async (entry: HistoryEntry): Promise<void> => {
    if (!entry.host) return api.deleteHistory(owner.id, entry.repo, entry.id);
    const refused = await api.remoteRemoveAsleep(owner.id, entry.host, entry.id);
    if (refused) alert(refused);
  };
  const rows = new Map<string, { entry: HistoryEntry; item: HTMLElement; check: HTMLInputElement }>();
  let selected = new Set<string>();
  let anchor: string | null = null;
  const count = el('span', 'history-count');
  const selectAll = el('button', '', 'Все');
  const removeSelected = el('button', 'danger', 'Удалить') as HTMLButtonElement;
  const cancel = el('button', '', 'Отмена');
  const bar = el('div', 'history-bar');
  bar.append(count, selectAll, removeSelected, cancel);
  const filter = document.createElement('input');
  filter.type = 'search';
  filter.className = 'history-filter';
  filter.placeholder = 'Поиск сессии';
  filter.setAttribute('aria-label', 'Поиск по заголовку, репозиторию и хосту');
  filter.spellcheck = false;
  filter.value = historyQuery;
  const empty = el('div', 'history-note', 'Ничего не найдено');
  const favTitle = el('div', 'menu-title history-group', 'Избранное');
  const restTitle = el('div', 'menu-title history-group', 'Остальные');
  const head = el('div', 'history-head');
  head.append(filter, bar);
  const sync = (): void => {
    bar.hidden = !selected.size;
    historyEl.classList.toggle('selecting', selected.size > 0);
    count.textContent = `Выбрано: ${selected.size}`;
    for (const [key, { item, check }] of rows) {
      const on = selected.has(key);
      item.classList.toggle('selected', on);
      item.setAttribute('aria-selected', String(on));
      check.checked = on;
    }
  };
  const pick = (key: string, mode: 'toggle' | 'range'): void => {
    selected = clickSelection([...rows.keys()], selected, anchor, key, mode);
    anchor = key;
    sync();
  };
  const clear = (): void => {
    selected = new Set();
    anchor = null;
    sync();
  };
  const dropRow = (key: string): void => {
    rows.get(key)?.item.remove();
    rows.delete(key);
    selected.delete(key);
  };
  const afterDelete = (): void => {
    if (!rows.size) renderHistory(owner, 'Прошлых сессий нет', note);
    else applyFilter();
  };
  const deleteSelected = async (): Promise<void> => {
    const targets = [...rows].filter(([key]) => selected.has(key));
    const remote = targets.some(([, { entry }]) => entry.host) ? ' Клоны спящих удалённых сессий на хостах будут удалены, кроме клонов с незапушенной работой.' : '';
    if (!targets.length || !confirm(`Удалить ${sessionsCount(targets.length)}? Журналы будут стёрты, продолжить эти сессии станет нельзя.${remote}`)) return;
    removeSelected.disabled = true;
    const failed: string[] = [];
    for (const [key, { entry }] of targets) {
      try {
        await removeEntry(entry);
        dropRow(key);
      } catch (err) {
        failed.push(`«${entry.title}»: ${String(err)}`);
      }
    }
    removeSelected.disabled = false;
    afterDelete();
    if (failed.length) alert(`Не удалось удалить:\n${failed.join('\n')}`);
  };
  const applyFilter = (): void => {
    let favShown = 0;
    let restShown = 0;
    for (const [key, { entry, item }] of rows) {
      item.hidden = !historyMatch(entry, historyQuery);
      if (item.hidden) selected.delete(key);
      else if (entry.favorite) favShown++;
      else restShown++;
    }
    favTitle.hidden = !favShown;
    restTitle.hidden = !favShown || !restShown;
    empty.hidden = favShown + restShown > 0;
    sync();
    rove(historyEl, HISTORY_ROW);
  };
  filter.addEventListener('input', () => {
    historyQuery = filter.value;
    applyFilter();
  });
  filter.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && filter.value) {
      event.preventDefault();
      event.stopPropagation();
      filter.value = historyQuery = '';
      applyFilter();
    }
  });
  selectAll.addEventListener('click', () => {
    selected = new Set([...rows].filter(([, { item }]) => !item.hidden).map(([key]) => key));
    sync();
  });
  removeSelected.addEventListener('click', () => void deleteSelected());
  cancel.addEventListener('click', clear);
  for (const entry of all) {
    const key = keyOf(entry);
    const item = asMenuItem(el('div', 'menu-item history-item'), 'option');
    item.dataset.key = key;
    item.classList.toggle('favorite', !!entry.favorite);
    item.title = `${entry.host ? `Разбудить на ${entry.host}` : 'Продолжить'}: ${entry.title}\nВыделить: ${shortcut(mac, 'щелчок')}, диапазон: Shift+щелчок\nИзбранное: звезда или *`;
    const star = el('button', 'history-star', entry.favorite ? '★' : '☆');
    star.title = entry.favorite ? 'Убрать из избранного (*)' : 'В избранное (*)';
    star.setAttribute('aria-pressed', String(!!entry.favorite));
    star.tabIndex = -1;
    star.addEventListener('click', (event) => {
      event.stopPropagation();
      toggleFavorite(entry);
    });
    const check = document.createElement('input');
    check.type = 'checkbox';
    check.className = 'history-check';
    check.title = 'Выделить';
    check.tabIndex = -1;
    check.addEventListener('click', (event) => {
      event.stopPropagation();
      pick(key, event.shiftKey ? 'range' : 'toggle');
    });
    const remove = el('button', 'close', '×');
    remove.title = 'Удалить сессию (Delete)';
    // Запись в порядке табуляции одна, поэтому кнопка удаления с клавиатуры - Delete на записи.
    remove.tabIndex = -1;
    remove.addEventListener('click', (event) => {
      event.stopPropagation();
      const what = entry.host
        ? `Удалить спящую сессию «${entry.title}» на ${entry.host}? Её клоны будут удалены, кроме клонов с незапушенной работой; продолжить её станет нельзя.`
        : `Удалить сессию «${entry.title}»? Её журнал будет стёрт, продолжить её станет нельзя.`;
      if (!confirm(what)) return;
      removeEntry(entry)
        .then(() => {
          dropRow(key);
          afterDelete();
        })
        .catch((err) => alert(String(err)));
    });
    item.append(
      check,
      el('span', 'history-title', entry.title),
      el('span', 'repo-path', `${basename(entry.repo)}${entry.host ? ` · ${entry.host} · спит` : ''}${entry.child ? ' · дочерняя' : ''} · ${ago(entry.updated, Date.now())}`),
      star,
      remove,
    );
    item.addEventListener('click', (event) => {
      // Пока что-то выделено, щелчок продолжает выделять: продолжить сессию случайно посреди отбора нельзя.
      if (event.shiftKey) pick(key, 'range');
      else if (commandKey(event) || selected.size) pick(key, 'toggle');
      else if (entry.host) void wakeSession(owner, entry.host, entry.id, item);
      else void createSessionView(owner, entry.repo, undefined, entry.id).catch((err) => alert(String(err)));
    });
    item.addEventListener('keydown', (event) => {
      if (event.target !== item) return;
      if (event.key === 'Delete') {
        event.preventDefault();
        if (selected.size) void deleteSelected();
        else remove.click();
      } else if (event.key === '*') {
        event.preventDefault();
        toggleFavorite(entry);
      } else if (event.key === 'Escape' && selected.size) {
        event.preventDefault();
        clear();
      }
    });
    rows.set(key, { entry, item, check });
  }
  const items = [...rows.values()];
  const favItems = items.filter((row) => row.entry.favorite).map((row) => row.item);
  const restItems = items.filter((row) => !row.entry.favorite).map((row) => row.item);
  historyEl.replaceChildren(head, ...noteEl, ...(favItems.length ? [favTitle, ...favItems, restTitle] : []), ...restItems, empty);
  applyFilter();
  if (typing) {
    filter.focus();
    filter.setSelectionRange(filter.value.length, filter.value.length);
  }
}

const waking = new Set<string>();

/** Разбуженная сессия получает вкладку как подхваченная; из «Истории» её строка уходит при следующей загрузке. */
async function wakeSession(owner: Project, host: string, sid: string, item: HTMLElement): Promise<void> {
  // Пробуждение идёт секунды (зеркало, доступы, ssh): повторный щелчок по той же строке ничего не начинает.
  if (waking.has(sid)) return;
  waking.add(sid);
  item.classList.add('waking');
  item.setAttribute('aria-busy', 'true');
  try {
    const info = await api.remoteWake(owner.id, host, sid);
    await createSessionView(owner, info.dirs[0], undefined, undefined, info);
  } catch (err) {
    alert(`Сессия на ${host} не проснулась: ${ipcErrorText(err)}`);
  } finally {
    waking.delete(sid);
    item.classList.remove('waking');
    item.removeAttribute('aria-busy');
    void loadHistory();
  }
}

async function loadHistory(): Promise<void> {
  const owner = project;
  if (!owner) {
    historyEl.replaceChildren(el('div', 'menu-title', 'Нет проекта'));
    return;
  }
  if (!historyEl.childElementCount) renderHistory(owner, 'Загрузка…');
  const local = await api.listHistory(owner.id).catch((err) => String(err));
  if (project !== owner) return;
  const show = (entries: HistoryEntry[] | string, note = ''): void =>
    renderHistory(owner, typeof entries === 'string' || entries.length ? entries : 'Прошлых сессий нет', note);
  if (!owner.hosts?.length || typeof local === 'string') return show(local);
  // «Прошлых сессий нет» до ответа хостов было бы неправдой: их спящие ещё могут прийти.
  show(local.length ? local : 'Загрузка…', 'Спящие сессии на хостах загружаются…');
  const remote = await api.listRemoteHistory(owner.id).catch((err) => ({ entries: [], unreachable: [{ host: 'хосты', reason: ipcErrorText(err) }] }));
  if (project !== owner) return;
  const note = remote.unreachable.map(({ host, reason }) => `${host}: нет связи (${reason}), спящие сессии не показаны`).join('\n');
  show([...local, ...remote.entries].sort((a, b) => b.updated - a.updated), note);
}

function showSideView(history: boolean): void {
  selectTab(sideFiles, !history);
  selectTab(sideHistory, history);
  treeHeader.hidden = treeEl.hidden = history;
  historyEl.hidden = !history;
  if (history) void loadHistory();
}

// ---------- задачи трекеров ----------

function startTask(task: Task, anchor: HTMLElement, button?: string): void {
  if (!project) return;
  const existing = taskSessions.get(project.id, task.key);
  const decision = decideStart(!!existing, task.repos, project.repos);
  if (decision.action === 'switch' && existing) activateSession(existing);
  else if (decision.action === 'create') void newSession(decision.repo, { task, ...(button ? { button } : {}) });
  else if (decision.action === 'menu') showRepoMenu(decision.repos, anchor, 'Где начать задачу', (repo) => void newSession(repo, { task, ...(button ? { button } : {}) }));
}

function startMr(mr: Mr, intent: MrIntent, anchor: HTMLElement, button?: string): void {
  const start: TrackerStart = button ? { mr, button } : { mr, intent };
  if (!project) return;
  const existing = taskSessions.get(project.id, mr.key);
  const decision = decideStart(!!existing, mr.repos, project.repos);
  if (decision.action === 'switch' && existing) activateSession(existing);
  else if (decision.action === 'create') void newSession(decision.repo, start);
  else if (decision.action === 'menu') showRepoMenu(decision.repos, anchor, 'Где открыть MR', (repo) => void newSession(repo, start));
}

/** Сессия по задаче Jira: повторное действие возвращает к открытой; репозиторий - у связанного MR из проекта, иначе единственный либо по выбору. */
function startJira(issue: JiraIssue, linked: Mr | undefined, anchor: HTMLElement, button?: string): void {
  if (!project) return;
  const existing = taskSessions.get(project.id, `jira:${issue.key}`);
  const { repos } = project;
  const ofMr = linked?.repos.filter((repo) => repos.includes(repo)) ?? [];
  const decision = decideStart(!!existing, ofMr.length ? ofMr : repos, repos);
  if (decision.action === 'switch' && existing) activateSession(existing);
  else if (decision.action === 'create') void newSession(decision.repo, { jira: issue, ...(button ? { button } : {}) });
  else if (decision.action === 'menu') showRepoMenu(decision.repos, anchor, 'Где начать задачу', (repo) => void newSession(repo, { jira: issue, ...(button ? { button } : {}) }));
}

function applyMrStatuses(result: MrListResult): void {
  for (const s of sessions) {
    if (!s.mr) continue;
    const fresh = findMr(result, s.mr.key);
    if (!fresh) continue;
    // pipeline null - вызов не удался: прежний пайплайн остаётся в заголовке.
    s.mr = { ...fresh, repos: s.mr.repos, pipeline: fresh.pipeline ?? s.mr.pipeline };
    updateSessionLabels(s);
  }
}

function trackedMrRefs(): MrRef[] {
  const refs = new Map<string, MrRef>();
  for (const s of sessions) {
    if (s.project === project && s.mr) refs.set(s.mr.key, refOf(s.mr));
  }
  return [...refs.values()];
}

function applyStatuses(result: TasksResult): void {
  for (const s of sessions) {
    if (!s.task) continue;
    const fresh = findTask(result, s.task.key);
    if (!fresh) continue;
    s.task = { ...fresh, repos: s.task.repos };
    updateSessionLabels(s);
  }
}

function trackedRefs(): TaskRef[] {
  const refs = new Map<string, TaskRef>();
  for (const s of sessions) {
    if (s.project === project && s.task) refs.set(s.task.key, { kind: s.task.kind, host: s.task.host, path: s.task.path, number: s.task.number });
  }
  return [...refs.values()];
}

const panel = new TrackerPanel({
  tasks: {
    project: () => project,
    projectHint,
    trackedRefs,
    applyStatuses,
    sessionOf: (key) => (project ? taskSessions.get(project.id, key) : undefined),
    startTask,
  },
  mrs: {
    project: () => project,
    projectHint,
    trackedRefs: trackedMrRefs,
    applyStatuses: applyMrStatuses,
    sessionOf: (key) => (project ? taskSessions.get(project.id, key) : undefined),
    startMr,
  },
  onClosed: () =>
    requestAnimationFrame(() => {
      if (!active) return;
      fitSession(active);
      if (!active.activeFile) active.term.focus();
    }),
});

const statusHub = new StatusHub({
  project: () => project,
  sessionOf: (key) => (project ? taskSessions.get(project.id, key) : undefined),
  startMr,
  startJira,
});
onLaunchButtonsChanged(() => {
  panel.repaint();
  statusHub.repaint();
});

const passportUi = new PassportUi({
  project: () => project,
  startProbe: (owner, repo) => void createSessionView(owner, repo, { passport: { kind: 'probe' } }).catch((error) => alert(ipcErrorText(error))),
  showSession: (id) => {
    const s = sessions.find((x) => x.id === id && !x.exited);
    if (!s) return false;
    activateSession(s);
    return true;
  },
  startFix: (owner, repo, capability) => void createSessionView(owner, repo, { passport: { kind: 'fix', capability } }).catch((error) => alert(ipcErrorText(error))),
});

// ---------- удалённая сессия ----------

let remoteStarts = 0;

function markRemoteStart(delta: number): void {
  remoteStarts += delta;
  startMenuButton.textContent = remoteStarts ? '⇄…' : '▾';
  startMenuButton.title = remoteStarts ? 'Запуск на хосте…' : 'Где запустить: локально или на хосте по SSH';
}

/** Стрелка у «Новой сессии»: локально - в репозитории, на хосте - затем меню репозитория; ветка - текущая локальная, задание человек пишет в терминал сам (D-32, D-33). */
function showStartMenu(anchor: HTMLElement): void {
  const owner = project;
  if (!owner?.repos.length) return;
  const onHost = (host: string): void => {
    if (owner.repos.length === 1) return void startRemote(owner, host, owner.repos[0]);
    showRepoMenu(owner.repos, anchor, `Репозиторий на ${host}`, (repo) => void startRemote(owner, host, repo));
  };
  showPickMenu(anchor, 'Где запустить Claude Code', [
    el('div', 'menu-title', 'Локально'),
    ...owner.repos.map((repo) => pickItem(basename(repo), repo, () => void newSession(repo))),
    el('div', 'menu-title', 'На хосте'),
    ...(owner.hosts ?? []).map((host) => pickItem(`⇄ ${host}`, undefined, () => onHost(host))),
  ]);
}

async function startRemote(owner: Project, host: string, repo: string): Promise<void> {
  const branch = await api.gitBranch(repo);
  if (!branch) return void alert(`Удалённая сессия на ${host}: у ${repo} нет текущей ветки, клонировать на хост нечего.`);
  markRemoteStart(1);
  try {
    const info = await api.createRemoteSession({ projectId: owner.id, host, repo, branch });
    await createSessionView(owner, info.dirs[0], undefined, undefined, info);
  } catch (error) {
    const text = `Удалённая сессия на ${host}: ${ipcErrorText(error)}`;
    if (!text.includes('Настройки → Хосты')) alert(text);
    else if (confirm(`${text}\n\nОткрыть настройки хостов?`)) {
      openHosts(owner);
      claudeTokenValue.focus();
    }
  } finally {
    markRemoteStart(-1);
  }
}

startMenuButton.addEventListener('click', (event) => {
  event.stopPropagation();
  if (repoMenu.hidden) showStartMenu(startMenuButton);
  else closeRepoMenu(true);
});

// ---------- настройки: хосты ----------

const claudeTokenValue = byId<HTMLInputElement>('claude-token-value');
const claudeTokenStatus = byId('claude-token-status');
const claudeTokenError = byId('claude-token-error');
const claudeTokenClear = byId<HTMLButtonElement>('claude-token-clear');
/** Проект, хост и предупреждение, с которыми открывают раздел не из списка: действуют один показ. */
let hostsRequest: { owner: Project; host?: string; warning?: string } | null = null;

function showClaudeTokenStatus(status: ClaudeTokenStatus): void {
  claudeTokenStatus.textContent = !status.set
    ? 'Токен не задан: агент работает, только если на хосте выполнен claude auth login.'
    : status.stored === 'disk'
      ? 'Токен задан и хранится на этой машине зашифрованным средствами системы.'
      : 'Токен задан только до выхода из Cyborg: шифрование системы недоступно (нет связки ключей), и на диск он не пишется.';
  claudeTokenClear.disabled = !status.set;
}

function showClaudeTokenError(text: string): void {
  claudeTokenError.textContent = text;
  claudeTokenError.hidden = !text;
}

function showHosts(): void {
  const { owner, host, warning } = hostsRequest ?? { owner: project };
  hostsRequest = null;
  showClaudeTokenError('');
  void api.claudeTokenStatus().then(showClaudeTokenStatus, (error) => showClaudeTokenError(ipcErrorText(error)));
  const hasHosts = !!owner?.hosts?.length;
  byId('host-disk-none').hidden = hasHosts;
  byId('host-disk-content').hidden = !hasHosts;
  hostDiskOwner = hasHosts ? owner : null;
  hostDisk = null;
  hostDiskChecked.clear();
  if (owner?.hosts?.length) {
    hostDiskHost.replaceChildren(...owner.hosts.map((h) => new Option(h, h)));
    if (host) hostDiskHost.value = host;
  }
  showHostWarning(warning);
  if (hasHosts) void loadHostDisk();
}

function hideHosts(): void {
  claudeTokenValue.value = '';
  hostDiskOwner = null;
}

function showHostWarning(warning = ''): void {
  hostDiskWarning.textContent = warning;
  hostDiskWarning.hidden = !warning;
  if (warning) byId('hosts-disk').scrollIntoView();
}

/** Раздел уже открыт - введённый токен и отметки остаются, добавляется только предупреждение. */
function openHosts(owner: Project, host?: string, warning?: string): void {
  if (settings.section !== 'hosts') hostsRequest = { owner, host, warning };
  else if (warning) showHostWarning(warning);
  settings.open('hosts');
}

byId('claude-token-save').addEventListener('click', async () => {
  try {
    const status = await api.setClaudeToken(claudeTokenValue.value);
    claudeTokenValue.value = '';
    showClaudeTokenError('');
    showClaudeTokenStatus(status);
  } catch (error) {
    showClaudeTokenError(ipcErrorText(error));
  }
});
claudeTokenClear.addEventListener('click', async () => {
  try {
    showClaudeTokenStatus(await api.clearClaudeToken());
    showClaudeTokenError('');
  } catch (error) {
    showClaudeTokenError(ipcErrorText(error));
  }
});

// ---------- настройки: окно ----------

const envPage = new EnvPage(api, () => project);
const telegramPage = new TelegramPage(api);
const cyborgPage = new CyborgPage(api);
const fontsPage = new FontsPage(applyFont);
const notificationsEnabled = byId<HTMLInputElement>('notifications-enabled');
notificationsEnabled.addEventListener('change', () => notifier.setEnabled(notificationsEnabled.checked));
const settings = new SettingsDialog({
  general: {
    show: () => {
      notificationsEnabled.checked = notifier.on;
      void fontsPage.show();
    },
    hide: () => undefined,
  },
  env: envPage,
  cyborg: cyborgPage,
  telegram: telegramPage,
  hosts: { show: showHosts, hide: hideHosts },
});
api.on<SettingsSection | null>('menu:settings', (section) => settings.open(section ?? undefined));
api.on<EnvView>('env:changed', (view) => envPage.update(view));
api.on<TelegramView>('telegram:changed', (view) => telegramPage.update(view));

const cyborgTab = byId<HTMLButtonElement>('cyborg-tab');
function showCyborgTab(tab: CyborgTab | null): void {
  cyborgPage.update(tab);
  cyborgTab.hidden = !tab;
  if (!tab) return;
  cyborgTab.dataset.level = tab.level;
  cyborgTab.title = `Сессия Cyborg ${tab.state}`;
  cyborgTab.setAttribute('aria-label', cyborgTab.title);
  const cards = cyborgTab.querySelector('.cards') as HTMLElement;
  cards.hidden = !tab.cards;
  cards.textContent = String(tab.cards);
}
cyborgTab.addEventListener('click', () => api.openCyborg());
api.on<CyborgTab | null>('cyborg-tab:changed', showCyborgTab);
void api.cyborgTab().then(showCyborgTab);

/** Вкладка сессии, запущенной с прежним окружением, помечена и предлагает перезапуск: разговор продолжается с новым. */
async function restartSession(s: Session): Promise<void> {
  if (!confirm('Перезапустить сессию с новым окружением? Разговор продолжится, процесс Claude Code начнётся заново.')) return;
  try {
    const reply = await api.restartSession(s.project.id, s.id);
    if (sessions.includes(s)) closeSession(s, true);
    const plan = restartPlan(reply, findSession);
    if (plan.kind === 'remote') await createSessionView(s.project, plan.info.dirs[0], undefined, undefined, plan.info);
    else if (plan.kind === 'local') await createSessionView(s.project, s.repo, undefined, plan.resume, undefined, plan.opener);
  } catch (err) {
    alert(`Сессия не перезапущена: ${ipcErrorText(err)}`);
  }
}

function markStale(s: Session, stale: { names: string[]; noRestart?: true } | undefined): void {
  s.stripTab.classList.toggle('env-stale', !!stale);
  const old = s.stripTab.querySelector('.env-restart');
  if (!stale) {
    if (s.envNote) {
      s.envNote = undefined;
      updateSessionLabels(s);
    }
    return old?.remove();
  }
  const title = staleTitle(stale.names, stale.noRestart);
  s.envNote = stale.noRestart ? title : undefined;
  updateSessionLabels(s);
  if (stale.noRestart) return old?.remove();
  if (old) return void old.setAttribute('title', title);
  const restart = el('button', 'env-restart', '↻');
  restart.setAttribute('title', title);
  restart.setAttribute('aria-label', 'Перезапустить сессию с новым окружением');
  restart.addEventListener('click', (event) => {
    event.stopPropagation();
    void restartSession(s);
  });
  s.stripTab.querySelector('.close')?.before(restart);
  if (!restart.parentElement) s.stripTab.append(restart);
}

function applyStale(list: { id: number; names: string[]; noRestart?: true }[]): void {
  const stale = new Map(list.map((x) => [x.id, x]));
  for (const s of sessions) markStale(s, stale.get(s.id));
}
api.on<{ id: number; names: string[]; noRestart?: true }[]>('session:env-stale', applyStale);
void api.envStale().then(applyStale);

// ---------- место на хостах ----------

const hostDiskHost = byId<HTMLSelectElement>('host-disk-host');
const hostDiskWarning = byId('host-disk-warning');
const hostDiskSummary = byId('host-disk-summary');
const hostDiskBody = byId('host-disk-table').querySelector('tbody') as HTMLTableSectionElement;
const hostDiskError = byId('host-disk-error');
const hostDiskPurge = byId<HTMLButtonElement>('host-disk-purge');
const hostDiskRefresh = byId<HTMLButtonElement>('host-disk-refresh');
let hostDiskOwner: Project | null = null;
let hostDisk: HostDisk | null = null;
const hostDiskChecked = new Set<string>();

function showHostDiskError(text: string): void {
  hostDiskError.textContent = text;
  hostDiskError.hidden = !text;
}

function renderHostDisk(): void {
  const rows = hostDisk ? diskRows(hostDisk, Date.now()) : [];
  hostDiskBody.replaceChildren(
    ...rows.map((row) => {
      const tr = el('tr');
      const box = document.createElement('input');
      box.type = 'checkbox';
      box.disabled = !row.selectable;
      box.checked = hostDiskChecked.has(row.sid);
      box.addEventListener('change', () => {
        if (box.checked) hostDiskChecked.add(row.sid);
        else hostDiskChecked.delete(row.sid);
        hostDiskPurge.disabled = !hostDiskChecked.size;
      });
      const check = el('td');
      check.append(box);
      tr.append(check, ...[row.title, row.state, row.branch, row.size, row.active, row.dirty].map((text) => el('td', '', text)));
      return tr;
    }),
  );
  if (hostDisk && !rows.length) {
    const empty = el('td', 'hint', 'Сессий на хосте нет.') as HTMLTableCellElement;
    empty.colSpan = 7;
    const tr = el('tr');
    tr.append(empty);
    hostDiskBody.append(tr);
  }
  hostDiskPurge.disabled = !hostDiskChecked.size;
}

async function loadHostDisk(): Promise<void> {
  const owner = hostDiskOwner;
  const host = hostDiskHost.value;
  if (!owner || !host) return;
  hostDisk = null;
  hostDiskChecked.clear();
  showHostDiskError('');
  hostDiskSummary.textContent = `Считается место на ${host}…`;
  hostDiskRefresh.disabled = true;
  renderHostDisk();
  try {
    const disk = await api.remoteDisk(owner.id, host);
    if (hostDiskHost.value !== host || hostDiskOwner !== owner) return;
    hostDisk = disk;
    hostDiskSummary.textContent = diskSummary(disk);
  } catch (error) {
    hostDiskSummary.textContent = '';
    showHostDiskError(ipcErrorText(error));
  } finally {
    hostDiskRefresh.disabled = false;
    renderHostDisk();
  }
}

hostDiskHost.addEventListener('change', () => void loadHostDisk());
hostDiskRefresh.addEventListener('click', () => void loadHostDisk());
hostDiskPurge.addEventListener('click', async () => {
  const owner = hostDiskOwner;
  if (!owner || !hostDisk) return;
  const { host } = hostDisk;
  const plan = purgePlan(hostDisk, hostDiskChecked);
  if (!plan.sids.length) return;
  if (!confirm(`Удалить отмеченные сессии (${plan.sids.length}) на ${host} вместе с клонами? Разговор спящей сессии тоже пропадёт.`)) return;
  const force = plan.dirty.length > 0 && confirm(`В этих клонах есть незапушенная работа:\n\n${plan.dirty.join('\n')}\n\nУдалить и их? «Отмена» - оставить их на хосте.`);
  hostDiskPurge.disabled = true;
  try {
    const results = [];
    for (const call of purgeCalls(plan, force)) results.push(...(await api.remotePurge(owner.id, host, call.sids, call.force)));
    const report = purgeReport(results);
    await loadHostDisk();
    showHostDiskError(report);
  } catch (error) {
    showHostDiskError(ipcErrorText(error));
    hostDiskPurge.disabled = false;
  }
});
api.on<{ host: string; free: number; total: number }>('remote:disk-low', ({ host, free }) => {
  const owner = project?.hosts?.includes(host) ? project : (state.projects.find((p) => p.hosts?.includes(host)) ?? null);
  if (!owner?.hosts?.length) return;
  const warning = `На ${host} мало места: свободно ${formatBytes(free)}. Удалите ненужные сессии.`;
  if (settings.mayOpen('hosts', `${warning}\n\nПерейти в раздел «Хосты»? Несохранённое в открытом разделе настроек пропадёт.`)) openHosts(owner, host, warning);
});

// Сессии, пережившие выход Cyborg, возвращаются вкладками: хосты проекта опрашиваются при открытии воркспейса.
async function discoverRemote(owner: Project): Promise<void> {
  if (!owner.hosts?.length) return;
  try {
    for (const info of await api.remoteDiscover(owner.id)) {
      if (!findSession(info.id)) await createSessionView(owner, info.dirs[0], undefined, undefined, info);
    }
  } catch (error) {
    console.error('Поиск удалённых сессий:', error);
  }
}

newSessionButton.addEventListener('click', (event) => {
  event.stopPropagation();
  toggleSessionMenu(newSessionButton);
});
bindTablist(byId('side-tabs'), 'Боковая панель');
bindTablist(sessionList, 'Сессии');
bindTabDrag(sessionList, (from, to) => {
  const moved = moveItem(
    sessions,
    sessions.findIndex((s) => s.stripTab === from),
    sessions.findIndex((s) => s.stripTab === to),
  );
  sessions.splice(0, sessions.length, ...moved);
  sessionList.append(...sessions.map((s) => s.stripTab));
});
selectTab(sideFiles, true);
selectTab(sideHistory, false);
sideFiles.addEventListener('click', () => showSideView(false));
sideHistory.addEventListener('click', () => showSideView(true));
bindList(repoMenu, '.menu-item');
historyEl.setAttribute('role', 'listbox');
historyEl.setAttribute('aria-label', 'Прошлые сессии');
historyEl.setAttribute('aria-multiselectable', 'true');
bindList(historyEl, HISTORY_ROW);
document.addEventListener('click', (event) => {
  if (!repoMenu.contains(event.target as Node)) closeRepoMenu(false);
});
window.addEventListener(
  'keydown',
  (event) => {
    if (commandBars.handleKey(event, active && !panel.isOpen ? active.command : null)) return;
    if (event.key === 'Escape' && !repoMenu.hidden) closeRepoMenu(true);
    if (commandKey(event) && !event.shiftKey && !event.altKey && event.key === '0') {
      event.preventDefault();
      event.stopPropagation();
      setFontSize(DEFAULT_FONT_SIZE);
    }
    if (commandKey(event) && event.shiftKey && event.code === 'KeyN') {
      event.preventDefault();
      event.stopPropagation();
      requestSession();
    }
  },
  true,
);

// ---------- окно ----------

function setFontSize(size: number): void {
  if (size === fontSize) return;
  fontSize = size;
  saveFontSize(size);
  for (const s of sessions) s.term.options.fontSize = size;
  applyMonacoFontSize(size);
  zoomTree();
  if (active) fitSession(active);
}

// zoom, а не font-size: высоты строк и бейджи дерева заданы в px и масштабируются вместе с текстом.
function zoomTree(): void {
  treeEl.style.zoom = String(fontSize / DEFAULT_FONT_SIZE);
}
zoomTree();

function applyFont(area: FontArea, family: string): void {
  if (area !== 'terminal') return document.documentElement.style.setProperty(`--font-${area}`, panelStack(family));
  api.consoleFont(family);
  for (const s of sessions) s.term.options.fontFamily = terminalStack(family);
  if (active) fitSession(active);
}
for (const area of FONT_AREAS) applyFont(area, loadFamily(area));

// В capture до xterm: иначе колесо с клавишей команд прокрутит историю терминала.
const wheelSteps = new WheelStepper();
window.addEventListener(
  'wheel',
  (event) => {
    if (!commandKey(event)) return;
    event.preventDefault();
    event.stopPropagation();
    setFontSize(stepFontSize(fontSize, wheelSteps.push(event.deltaY, event.timeStamp)));
  },
  { capture: true, passive: false },
);

onThemeChange(() => {
  for (const s of sessions) s.term.options.theme = terminalTheme();
  applyMonacoTheme();
});

new ResizeObserver(() => active && fitSession(active)).observe(sessionsEl);

const splitter = byId('splitter');
splitter.addEventListener('mousedown', (down) => {
  down.preventDefault();
  splitter.classList.add('dragging');
  const move = (event: MouseEvent) => {
    sidebar.style.width = `${Math.max(180, Math.min(event.clientX, window.innerWidth - 300))}px`;
  };
  const up = () => {
    splitter.classList.remove('dragging');
    window.removeEventListener('mousemove', move);
    window.removeEventListener('mouseup', up);
  };
  window.addEventListener('mousemove', move);
  window.addEventListener('mouseup', up);
});

// Кнопки-команды живут в файле настроек машины и в файле проекта: правка в них (редактором Cyborg или чужим) подхватывается без перезапуска (FR-12006).
function reloadCommands(): Promise<void> {
  return api.loadCommands().then((config) => {
    actionsView = resolveActions(config, mac);
    commandBars.setConfig(config);
  });
}
treeHeader.after(treeNotice);
bindTreeActions(treeEl, {
  mac,
  view: () => actionsView,
  ctx: () => (active ? { sessionId: active.id, projectId: active.project.id, remote: !!active.remote, exited: active.exited } : { projectId: project?.id ?? '' }),
  api,
  send: (text, submit) => {
    const s = active;
    if (!s || s.exited) return;
    api.input(s.id, text);
    // Enter отдельной записью, как у кнопок полосы: пакет «текст и Enter» TUI вправе принять за вставку.
    if (submit) window.setTimeout(() => s.exited || api.input(s.id, '\r'), 150);
  },
  paste: (paths) => {
    const s = active;
    const text = pastePaths(paths);
    if (s && !s.exited && text) s.term.paste(text);
  },
  newSession: async (root, start) => {
    const owner = project;
    if (!owner) return;
    try {
      await createSessionView(owner, root, { action: start.action });
    } catch (error) {
      throw new Error(ipcErrorText(error));
    }
  },
  say: sayTree,
  reveal: (job) => jobNotices.reveal(job),
  rowAlive: (key) => [...treeEl.querySelectorAll<HTMLElement>('[role="treeitem"]')].some((row) => row.dataset.key === key),
  refresh: () => void (active ? renderTree(active, false) : renderProjectTree(false)),
});
window.addEventListener('focus', () => {
  void reloadCommands();
  void reloadLaunchButtons();
  void buttonsDialog.refresh();
});
const buttonsDialog = initButtonsDialog({
  mac,
  isFresh: (key) => commandBars.isFresh(key),
  seen: (key) => commandBars.seen(key),
  saved: () => {
    void reloadCommands();
    void reloadLaunchButtons();
  },
});
api.on<void>('menu:buttons', () => void buttonsDialog.open());
api.onButtonsChanged((notice) => {
  void Promise.all([reloadCommands(), reloadLaunchButtons()]).then(() => commandBars.announce(active?.id ?? null, notice));
  void buttonsDialog.refresh();
});
const claudeMdEditor = initClaudeMdEditor();
api.on<void>('menu:claude-md', () => void claudeMdEditor.open());
// Ищется по тем корням, которые человек видит в дереве: у сессии свои, без сессии - репозитории проекта; у удалённой вкладки - на хосте.
const searchDialog = new SearchDialog({
  roots: () => (active ? treeRoots(active) : (project?.repos ?? []).map((repo) => ({ path: repo, label: basename(repo), hint: 'репозиторий проекта' }))),
  open: openAnywhere,
  fs: () => active?.remote?.fs ?? localFs,
});
api.on<SearchMode>('menu:search', (mode) => searchDialog.open(mode));
// Расширения читаются по репозиториям проекта и по рабочему каталогу активной сессии.
const extensionsDialog = new ExtensionsDialog({
  context: () => ({ repos: project?.repos ?? [], session: active && !active.remote ? { root: active.root, repo: active.repo } : null }),
});
api.on<ExtensionsTab>('menu:extensions', (tab) => extensionsDialog.open(tab));

void Promise.all([api.workspaceInfo(), api.loadProjects(), bundledFontReady()]).then(async ([info, loaded]) => {
  workspaceFile = info.file;
  workspaceName = info.name;
  workspaceHome = info.home;
  workspaceSep = info.sep;
  state = loaded;
  void reloadCommands();
  void reloadLaunchButtons();
  const problem = await api.projectsProblem();
  selectProject(state.projects.find((p) => p.id === state.lastProjectId) ?? state.projects[0] ?? null, false);
  for (const owner of state.projects) void discoverRemote(owner);
  if (problem) alert(projectsProblemText(problem, workspaceFile));
  if (!workspaceFile) openWorkspaceDialog();
});
