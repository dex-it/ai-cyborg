import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { writeJsonAtomic } from './jsonfile';
import { isAlive } from './pid';
import { canonicalRepo, type Project, type ProjectsState } from './projects';
import { validateProjectsState } from './trackers';

// Файл воркспейса - набор проектов {projects, lastProjectId} по любому пути (ADR-0014); прежний userData/projects.json - тоже воркспейс.

export const RECENT_LIMIT = 10;
export const RECENT_FILE = 'recent-workspaces.json';
export const OPEN_DIR_FILE = 'workspace-open-dir.json';
export const LEGACY_FILE = 'projects.json';
const FRESH_LOCK_MS = 2000;

// ---------- аргументы ----------

export type WorkspaceArg = { kind: 'none' } | { kind: 'file'; file: string } | { kind: 'error'; reason: string };

/** Каталог, от которого считается относительный `--workspace`: лаунчер `cyborg` переходит в репозиторий и передаёт каталог вызова в CYBORG_CWD. */
export const argvCwd = (env: NodeJS.ProcessEnv, cwd: string): string => env.CYBORG_CWD || cwd;

/** `--workspace <файл>` и `--workspace=<файл>`; относительный путь - от рабочего каталога, значение-флаг не путь. */
export function parseWorkspaceArg(argv: string[], cwd: string): WorkspaceArg {
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    let value: string | undefined;
    if (arg === '--workspace') value = argv[i + 1];
    else if (arg.startsWith('--workspace=')) value = arg.slice('--workspace='.length);
    else continue;
    if (!value || value.startsWith('--')) return { kind: 'error', reason: '--workspace без пути к файлу' };
    return { kind: 'file', file: path.resolve(cwd, value) };
  }
  return { kind: 'none' };
}

/** Каталог вместо файла воркспейса: причина или null. */
export function directoryProblem(file: string): string | null {
  try {
    return fs.statSync(file).isDirectory() ? `${file} - каталог, а не файл воркспейса` : null;
  } catch {
    return null;
  }
}

// ---------- имена и пути ----------

/** Путь без символьных ссылок; файла нет - ссылки разрешаются у каталога, имя остаётся. */
export function canonicalWorkspace(file: string): string {
  const abs = path.resolve(file);
  try {
    return fs.realpathSync(abs);
  } catch {
    return path.join(canonicalRepo(path.dirname(abs)), path.basename(abs));
  }
}

/** Каталог sessionData воркспейса: ключ по каноническому пути разводит одноимённые файлы разных папок. */
export function sessionDirOf(userData: string, file: string): string {
  const hash = createHash('sha256').update(canonicalWorkspace(file)).digest('hex').slice(0, 16);
  return path.join(userData, 'workspaces', hash);
}

export const legacyFileOf = (userData: string): string => path.join(userData, LEGACY_FILE);

export function isLegacyWorkspace(userData: string, file: string): boolean {
  return canonicalWorkspace(file) === canonicalWorkspace(legacyFileOf(userData));
}

/** Расширение файла воркспейса: новые файлы создаются с ним, прежние `.json` по-прежнему открываются. */
export const WORKSPACE_EXT = '.cyws';

/** Фильтр окон выбора файла воркспейса: новое расширение первым и по умолчанию, прежнее вторым. */
export const WORKSPACE_FILTERS = [
  { name: 'Воркспейс Cyborg (*.cyws)', extensions: ['cyws'] },
  { name: 'Прежний воркспейс (*.json)', extensions: ['json'] },
];

/** Имя воркспейса в заголовке окна: имя файла без `.cyws` либо `.cyborg.json`, иначе без последнего расширения. */
export function workspaceDisplayName(file: string): string {
  const base = path.basename(file);
  for (const ext of [WORKSPACE_EXT, '.cyborg.json']) {
    if (base.toLowerCase().endsWith(ext) && base.length > ext.length) return base.slice(0, -ext.length);
  }
  return path.parse(base).name || base;
}

// ---------- замок ----------

export const lockPathOf = (file: string): string => `${file}.lock`;

export type LockState = { busy: false } | { busy: true; pid: number | null };

function readLock(lock: string): { pid: number | null; fresh: boolean } | null {
  let text: string;
  let mtimeMs: number;
  try {
    text = fs.readFileSync(lock, 'utf8').trim();
    mtimeMs = fs.statSync(lock).mtimeMs;
  } catch {
    return null;
  }
  const pid = /^\d+$/.test(text) ? Number(text) : null;
  return { pid, fresh: Date.now() - mtimeMs < FRESH_LOCK_MS };
}

// Свежий файл без pid занят: его создали, но ещё не успели записать pid.
function classify(held: { pid: number | null; fresh: boolean } | null, alive: (pid: number) => boolean): LockState {
  if (!held) return { busy: false };
  if (held.pid !== null) return alive(held.pid) ? { busy: true, pid: held.pid } : { busy: false };
  return held.fresh ? { busy: true, pid: null } : { busy: false };
}

function lockState(lock: string, alive: (pid: number) => boolean): LockState {
  return classify(readLock(lock), alive);
}

/** Занят ли файл живым инстансом - без захвата. */
export function isWorkspaceBusy(file: string, alive: (pid: number) => boolean = isAlive): LockState {
  return lockState(lockPathOf(file), alive);
}

export type LockResult = { status: 'locked' } | { status: 'busy'; pid: number | null } | { status: 'unlocked' };

// Каталог без записи замка не даёт: воркспейс открывается без него, его save всё равно откажет.
const NO_LOCK_CODES = new Set(['EACCES', 'EROFS', 'ENOENT', 'EPERM', 'ENOTDIR']);

/** Захват замка `<файл>.lock` с pid: 'wx' пропускает ровно один инстанс, замок мёртвого процесса перехватывается. */
export function tryLock(file: string, pid = process.pid, alive: (pid: number) => boolean = isAlive): LockResult {
  const lock = lockPathOf(file);
  const create = (): LockResult | 'exists' => {
    try {
      fs.writeFileSync(lock, String(pid), { flag: 'wx' });
      return { status: 'locked' };
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code ?? '';
      if (code === 'EEXIST') return 'exists';
      if (NO_LOCK_CODES.has(code)) return { status: 'unlocked' };
      throw error;
    }
  };
  const first = create();
  if (first !== 'exists') return first;
  const held = readLock(lock);
  const state = classify(held, alive);
  if (state.busy) return { status: 'busy', pid: state.pid };
  if (held) {
    // Замок убирается переименованием, а не unlink: между проверкой и удалением его мог занять другой инстанс.
    // Снятый файл сверяется с увиденным мёртвым замком; чужой живой возвращается на место.
    const stale = `${lock}.${pid}.stale`;
    let moved = true;
    try {
      fs.renameSync(lock, stale);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return { status: 'unlocked' };
      moved = false;
    }
    if (moved) {
      const taken = readLock(stale);
      const same = !taken || (taken.pid === held.pid && (taken.pid !== null || !taken.fresh));
      if (!same) {
        try {
          fs.linkSync(stale, lock);
        } catch {
          // Замок уже занят третьим: вернуть нечего.
        }
      }
      try {
        fs.unlinkSync(stale);
      } catch {
        // Файла уже нет.
      }
      if (!same) return { status: 'busy', pid: taken?.pid ?? null };
    }
  }
  const second = create();
  if (second !== 'exists') return second;
  return { status: 'busy', pid: readLock(lock)?.pid ?? null };
}

/** Удаляет замок, только если в нём свой pid. */
export function releaseLock(file: string, pid = process.pid): void {
  const lock = lockPathOf(file);
  if (readLock(lock)?.pid !== pid) return;
  try {
    fs.unlinkSync(lock);
  } catch {
    // Замок уже убран.
  }
}

// ---------- недавние ----------

export function readRecent(userData: string): string[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(fs.readFileSync(path.join(userData, RECENT_FILE), 'utf8'));
  } catch {
    return [];
  }
  const list = (parsed as { recent?: unknown } | null)?.recent;
  if (!Array.isArray(list)) return [];
  const seen = new Set<string>();
  for (const item of list) if (typeof item === 'string' && path.isAbsolute(item)) seen.add(item);
  return [...seen].slice(0, RECENT_LIMIT);
}

// Список - удобство: ошибка записи открытие не блокирует.
function writeRecent(userData: string, recent: string[]): void {
  try {
    writeJsonAtomic(path.join(userData, RECENT_FILE), { recent });
  } catch {
    // Недоступный userData виден и без этого списка.
  }
}

export function touchRecent(userData: string, file: string): string[] {
  const recent = [file, ...readRecent(userData).filter((p) => p !== file)].slice(0, RECENT_LIMIT);
  writeRecent(userData, recent);
  return recent;
}

export function forgetRecent(userData: string, file: string): string[] {
  const recent = readRecent(userData).filter((p) => p !== file);
  writeRecent(userData, recent);
  return recent;
}

const isDir = (dir: string): boolean => {
  try {
    return fs.statSync(dir).isDirectory();
  } catch {
    return false;
  }
};

/** Каталог, с которого начинается выбор файла воркспейса: где выбран прошлый, иначе каталог последнего из «Недавних». */
export function readOpenDir(userData: string): string | undefined {
  let dir: unknown;
  try {
    dir = (JSON.parse(fs.readFileSync(path.join(userData, OPEN_DIR_FILE), 'utf8')) as { dir?: unknown } | null)?.dir;
  } catch {
    dir = undefined;
  }
  if (typeof dir === 'string' && path.isAbsolute(dir) && isDir(dir)) return dir;
  return readRecent(userData).map((file) => path.dirname(file)).find(isDir);
}

export function rememberOpenDir(userData: string, file: string): void {
  try {
    writeJsonAtomic(path.join(userData, OPEN_DIR_FILE), { dir: path.dirname(file) });
  } catch {
    // Как и «Недавние» - удобство, открытие не блокирует.
  }
}

// ---------- выбор воркспейса при старте ----------

export type Startup = { kind: 'workspace'; file: string; legacy: boolean } | { kind: 'first-run' };

export interface StartupDeps {
  recent: string[];
  legacyFile: string;
  isFile(file: string): boolean;
  /** Берёт замок: выбор и захват - одна операция. */
  tryLock(file: string): 'ok' | 'busy';
  isLegacy(file: string): boolean;
}

/** «Недавние» по порядку, пропавший и занятый пропускаются (из списка не удаляются); пустые «Недавние» - прежний projects.json; исчерпано - первый запуск. */
export function resolveStartup(deps: StartupDeps): Startup {
  const candidates = deps.recent.length ? deps.recent : [deps.legacyFile];
  for (const file of candidates) {
    if (!deps.isFile(file)) continue;
    if (deps.tryLock(file) === 'busy') continue;
    return { kind: 'workspace', file, legacy: deps.isLegacy(file) };
  }
  return { kind: 'first-run' };
}

export const isRegularFile = (file: string): boolean => {
  try {
    return fs.statSync(file).isFile();
  } catch {
    return false;
  }
};

// ---------- создание ----------

export interface CreateRequest {
  name: string;
  file: string;
  project: Project;
}

/** Запрос workspace:create: проект проходит ту же проверку, что при сохранении; нужны имя и репозиторий. */
export function validateCreateRequest(raw: unknown): CreateRequest | { error: string } {
  if (typeof raw !== 'object' || raw === null) return { error: 'Некорректный запрос' };
  const { name, file, project } = raw as Partial<CreateRequest>;
  if (typeof name !== 'string' || !name.trim()) return { error: 'Нужно имя воркспейса' };
  if (typeof file !== 'string' || !file.trim()) return { error: 'Нужен файл воркспейса' };
  if (!path.isAbsolute(file)) return { error: 'Нужен полный путь' };
  if (path.extname(file).toLowerCase() !== WORKSPACE_EXT) return { error: `Файл воркспейса должен иметь расширение ${WORKSPACE_EXT}` };
  const valid = validateProjectsState({ projects: [project], lastProjectId: null })?.projects[0];
  if (!valid || typeof valid.id !== 'string' || typeof valid.name !== 'string' || !valid.name.trim()) return { error: 'Нужно название проекта' };
  if (!Array.isArray(valid.repos) || !valid.repos.length || valid.repos.some((r) => typeof r !== 'string' || !path.isAbsolute(r))) {
    return { error: 'Нужен хотя бы один репозиторий с полным путём' };
  }
  return { name: name.trim(), file: path.normalize(file), project: valid };
}

export type CreateResult = { file: string } | { exists: true } | { error: string };

/** Пишет файл с первым проектом; существующий не перезаписывается ('wx' закрывает и гонку между проверкой и записью). */
export function createWorkspaceFile(request: CreateRequest): CreateResult {
  const { file, project } = request;
  try {
    if (!fs.statSync(path.dirname(file)).isDirectory()) return { error: 'Папка не существует' };
  } catch {
    return { error: 'Папка не существует' };
  }
  if (fs.existsSync(file)) return { exists: true };
  const state: ProjectsState = { projects: [project], lastProjectId: project.id };
  try {
    fs.writeFileSync(file, JSON.stringify(state, null, 2), { flag: 'wx' });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') return { exists: true };
    return { error: `Не удалось записать файл: ${(error as Error).message}` };
  }
  return { file };
}

// ---------- запуск отдельного инстанса ----------

export interface LaunchContext {
  packaged: boolean;
  appPath: string;
  userData: string;
  argv: string[];
  file: string;
}

// Путь приложения нужен только неупакованному запуску (execPath - бинарь Electron); форма `--workspace=` защищает путь с ведущим «-».
export function launchArgs(ctx: LaunchContext): string[] {
  return [
    ...(ctx.packaged ? [] : [ctx.appPath]),
    `--user-data-dir=${ctx.userData}`,
    ...(ctx.argv.includes('--no-sandbox') ? ['--no-sandbox'] : []),
    `--workspace=${ctx.file}`,
  ];
}

interface ChildLike {
  once(event: 'spawn', cb: () => void): unknown;
  once(event: 'error', cb: (error: Error) => void): unknown;
  unref(): void;
}
export type SpawnFn = (command: string, args: string[], options: { detached: boolean; stdio: 'ignore'; cwd?: string; env?: NodeJS.ProcessEnv }) => ChildLike;

/** Независимый процесс, живущий после выхода породившего; сбой запуска - в результате, не исключением. */
export function launchInstance(
  spawnFn: SpawnFn,
  execPath: string,
  args: string[],
  extra: { cwd?: string; env?: NodeJS.ProcessEnv } = {},
): Promise<{ error?: string }> {
  return new Promise((resolve) => {
    let child: ChildLike;
    try {
      child = spawnFn(execPath, args, { detached: true, stdio: 'ignore', ...extra });
    } catch (error) {
      resolve({ error: (error as Error).message });
      return;
    }
    child.once('spawn', () => {
      child.unref();
      resolve({});
    });
    child.once('error', (error) => resolve({ error: error.message }));
  });
}

// ---------- открытие из меню ----------

export type OpenResult = { ok: true } | { busy: { pid: number | null; lock: string } } | { missing: true } | { error: string };

export interface OpenDeps {
  userData: string;
  hasWorkspace(): boolean;
  /** Инстанс без воркспейса открывает файл в своём окне. */
  openHere(file: string): OpenResult;
  launch(file: string): Promise<{ error?: string }>;
  isFile?(file: string): boolean;
  isAlive?(pid: number): boolean;
}

/** Занятый живым инстансом (в том числе этим) файл не открывается; с воркспейсом - новый процесс, без - это окно. */
export async function openWorkspaceFile(input: string, deps: OpenDeps): Promise<OpenResult> {
  const file = canonicalWorkspace(input);
  if (!(deps.isFile ?? isRegularFile)(file)) return { missing: true };
  const state = isWorkspaceBusy(file, deps.isAlive);
  if (state.busy) return { busy: { pid: state.pid, lock: lockPathOf(file) } };
  if (!deps.hasWorkspace()) return deps.openHere(file);
  const launched = await deps.launch(file);
  if (launched.error !== undefined) return { error: launched.error };
  return { ok: true };
}

export interface ReplaceDeps {
  current: string | null;
  /** false - пользователь отказался завершать работающие сессии. */
  confirm(): boolean;
  endSessions(): void;
  openHere(file: string): OpenResult;
  /** Замок прежнего воркспейса отпускается, только когда новый уже взят: иначе сбой оставил бы окно без замка. */
  releasePrevious(): void;
  isFile?(file: string): boolean;
  isAlive?(pid: number): boolean;
}

/** Смена воркспейса в этом окне: сессии прежнего завершаются; файл проверяется до вопроса, чтобы не завершать их зря. */
export function replaceWorkspace(input: string, deps: ReplaceDeps): OpenResult | { cancelled: true } {
  const file = canonicalWorkspace(input);
  if (file === deps.current) return { cancelled: true };
  if (!(deps.isFile ?? isRegularFile)(file)) return { missing: true };
  const state = isWorkspaceBusy(file, deps.isAlive);
  if (state.busy) return { busy: { pid: state.pid, lock: lockPathOf(file) } };
  if (!deps.confirm()) return { cancelled: true };
  deps.endSessions();
  const result = deps.openHere(file);
  if ('ok' in result) deps.releasePrevious();
  return result;
}

/** Клик по «Недавним»: пропавший файл называется ошибкой и убирается из списка. */
export async function openRecentWorkspace(file: string, deps: OpenDeps): Promise<OpenResult> {
  const result = await openWorkspaceFile(file, deps);
  if ('missing' in result) forgetRecent(deps.userData, file);
  return result;
}

export type CreateOutcome = { exists: true } | { error: string } | { opened: OpenResult };

/** Создание из окна: файл пишется сразу, ложится в «Недавние» и открывается. */
export async function createAndOpen(raw: unknown, deps: OpenDeps): Promise<CreateOutcome> {
  const request = validateCreateRequest(raw);
  if ('error' in request) return request;
  const created = createWorkspaceFile(request);
  if ('error' in created || 'exists' in created) return created;
  touchRecent(deps.userData, canonicalWorkspace(created.file));
  return { opened: await openWorkspaceFile(created.file, deps) };
}
