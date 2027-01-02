import fs from 'node:fs';
import { MAX_JIRA_PROJECTS, PROJECT_KEY } from './jira-keys';
import { keepCorruptCopy, writeJsonAtomic } from './jsonfile';
import { mainRepoOf, readProjectFile, writeProjectFile, projectFileOf } from './project-config';

export { MAX_JIRA_PROJECTS, PROJECT_KEY } from './jira-keys';

export interface TrackerSettings {
  github: boolean;
  gitlab: boolean;
}

/** Jira проекта (FR-11001, FR-11012, ADR-0013): включена ли и какие проекты Jira показываются; пусто - проект, сохранённый `jira init`. */
export interface JiraSettings {
  enabled: boolean;
  /** Ключи проектов Jira в верхнем регистре, без повторов, не больше MAX_JIRA_PROJECTS. */
  projects: string[];
}

export interface Project {
  id: string;
  name: string;
  description: string;
  repos: string[];
  /** Источники задач проекта (FR-1010). */
  trackers: TrackerSettings;
  /** Jira проекта; поля нет - Jira выключена. */
  jira?: JiraSettings;
  /** Алиасы хостов ~/.ssh/config для удалённых сессий (ADR-0020); поля нет - хостов нет. */
  hosts?: string[];
  /** Хосты из hosts, куда пробрасывается микрофон этого компьютера для /voice; поля нет - никуда. */
  voiceHosts?: string[];
}

export const MAX_HOSTS = 32;
/** Без пробельных, управляющих (Cc, включая C1) и направляющих текст символов; ведущий «-» - ключ ssh. */
export const HOST_ALIAS = /^[^\s\p{Cc}\u200e\u200f\u202a-\u202e\u2066-\u2069-][^\s\p{Cc}\u200e\u200f\u202a-\u202e\u2066-\u2069]{0,254}$/u;

/** Хосты из файла: строки по форме, без повторов, не больше MAX_HOSTS; не массив - null. */
export function readHosts(value: unknown): string[] | null {
  if (!Array.isArray(value)) return null;
  const hosts = value.filter((h): h is string => typeof h === 'string' && HOST_ALIAS.test(h));
  return [...new Set(hosts)].slice(0, MAX_HOSTS);
}

/** Хосты при сохранении: нет поля - допустимо, есть - массив по форме до MAX_HOSTS; иначе null. */
export function validateHosts(value: unknown): string[] | null | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.length > MAX_HOSTS || value.some((h) => typeof h !== 'string' || !HOST_ALIAS.test(h))) return null;
  return [...new Set(value as string[])];
}

export interface ProjectsState {
  projects: Project[];
  lastProjectId: string | null;
}

/** Поле источников из файла: не обычный объект - null (поле считается отсутствующим); в объекте всё, кроме true, - «выключен». */
export function readTrackers(value: unknown): TrackerSettings | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  return { github: raw.github === true, gitlab: raw.gitlab === true };
}

/** Ключи из поля: строки по форме, в верхнем регистре, без повторов; null - что-то не по форме либо больше предела. */
function keysOf(value: unknown): string[] | null {
  if (!Array.isArray(value) || value.length > MAX_JIRA_PROJECTS) return null;
  const keys: string[] = [];
  for (const item of value) {
    if (typeof item !== 'string' || !PROJECT_KEY.test(item)) return null;
    const key = item.toUpperCase();
    if (!keys.includes(key)) keys.push(key);
  }
  return keys;
}

/** Поле Jira из файла: не обычный объект - null (поле считается отсутствующим); неверные ключи отбрасываются. */
export function readJira(value: unknown): JiraSettings | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  const projects = Array.isArray(raw.projects) ? raw.projects.filter((k): k is string => typeof k === 'string' && PROJECT_KEY.test(k)).slice(0, MAX_JIRA_PROJECTS) : [];
  return { enabled: raw.enabled === true, projects: [...new Set(projects.map((k) => k.toUpperCase()))] };
}

/** Jira проекта при сохранении: нет поля - допустимо (выключена); есть - булев enabled и ключи по форме; иначе null. */
export function validateJira(value: unknown): JiraSettings | null | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const { enabled, projects } = value as Record<string, unknown>;
  if (typeof enabled !== 'boolean') return null;
  const keys = keysOf(projects);
  return keys ? { enabled, projects: keys } : null;
}

/**
 * Путь репозитория без символьных ссылок: git (`rev-parse --show-toplevel`) и Claude Code (cwd события хука, имя каталога
 * журнала в ~/.claude/projects) называют репозиторий физическим путём, и с путём через ссылку (`/tmp`, `/var` на macOS,
 * ссылка на рабочий каталог) корень сессии, смена ветки и история расходились бы с репозиторием проекта. Каталога нет
 * (репозиторий удалён или перенесён) - путь остаётся как задан: проект с ним открывается, а дерево покажет ошибку.
 */
export function canonicalRepo(dir: string): string {
  try {
    return fs.realpathSync(dir);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT' || (error as NodeJS.ErrnoException).code === 'ENOTDIR') return dir;
    throw error;
  }
}

/** Что не так с файлом проектов при последнем чтении (ADR-0004, п.4). */
export interface ProjectsProblem {
  /** corrupt - файл прочитан, но не разобран; unreadable - прочитать не удалось (права, ошибка ввода-вывода). */
  kind: 'corrupt' | 'unreadable';
  /** Подробности для пользователя: причина разбора или код ошибки чтения. */
  detail: string;
  /** corrupt: путь копии исходных байт рядом с файлом проектов. */
  copy?: string;
}

/** Файл разобран, но не в форме состояния проектов: причина или null. */
function shapeProblem(state: unknown): string | null {
  if (typeof state !== 'object' || state === null || Array.isArray(state)) return 'корень файла не объект';
  const projects = (state as { projects?: unknown }).projects;
  if (!Array.isArray(projects)) return 'поле projects не массив';
  if (projects.some((p) => typeof p !== 'object' || p === null || Array.isArray(p))) return 'проект не объект';
  return null;
}

/** Поля файла воркспейса, которыми владеют свои каналы, а не состояние проектов окна. */
const OWN_FIELDS = ['commands'] as const;

// Общие поля одного файла достались бы всем проектам с этим репозиторием: они остаются в записи воркспейса.
function sharedMains(projects: Project[], mainsFile?: string): Set<string> {
  const seen = new Set<string>();
  const shared = new Set<string>();
  for (const p of projects) {
    const main = Array.isArray(p.repos) ? mainRepoOf(p, mainsFile) : null;
    if (!main) continue;
    if (seen.has(main)) shared.add(main);
    seen.add(main);
  }
  return shared;
}

/** Не удалось записать файл проекта в репозиторий; файл воркспейса к этому моменту уже записан. */
export class ProjectFileError extends Error {}

/** Слой кнопок и действий текущего проекта: файл проекта в главном репозитории, а где его разделов нет - прежние поля воркспейса. */
export interface ProjectLayer {
  project: Project;
  /** Файл проекта главного репозитория; у проекта без репозитория - null. */
  file: string | null;
  /** Раздел commands файла проекта, а без него - поле commands файла воркспейса. */
  commands: unknown;
  /** Раздел actions файла проекта; нет - undefined (прежний файл действий читает ActionStore). */
  actions: unknown;
  /** Файл проекта есть, но негоден или это ссылка: слой читается из прежних полей, запись отказывает. */
  problem?: string;
}

export interface ProjectLayerPatch {
  commands?: unknown[];
  /** Ключ есть - раздел заменяется (undefined убирает); ключа нет - раздел остаётся как есть. */
  actions?: unknown;
}

/** Общие поля проекта, которые живут в файле проекта; по ним решается, нужна ли запись. */
const sharedKey = (p: Project): string => JSON.stringify([p.name, p.description, p.trackers.github, p.trackers.gitlab, p.jira ? [p.jira.enabled, p.jira.projects] : null]);

/** Поля из файла проекта поверх записи воркспейса: негодное значение поля оставляет значение записи. */
function withFileFields(p: Project, data: Record<string, unknown>): Project {
  const trackers = readTrackers(data.trackers);
  const jira = readJira(data.jira);
  return {
    ...p,
    name: typeof data.name === 'string' && data.name.trim() ? data.name : p.name,
    description: typeof data.description === 'string' ? data.description : p.description,
    ...(trackers ? { trackers } : {}),
    ...(jira ? { jira } : {}),
  };
}

export class ProjectStore {
  private lastProblem: ProjectsProblem | null = null;
  /** Байты повреждённого файла, для которых копия уже сделана: повторное чтение того же файла копий не плодит. */
  private copied: Buffer | null = null;
  private unreadable = false;
  private scope: string | null = null;
  private fileProblems = new Map<string, string>();
  private readonly warned = new Set<string>();

  /** defaults - значения прежнего общего trackers.json для проекта без поля источников; читаются лениво; mainsFile - passport-local.json с отметками главных репозиториев. */
  constructor(
    private readonly file: string,
    private readonly defaults: () => TrackerSettings = () => ({ github: false, gitlab: false }),
    private readonly now: () => Date = () => new Date(),
    private readonly mainsFile?: string,
  ) {}

  /**
   * Файла нет - пустой перечень без замечаний. Файл повреждён - рядом копия его байт, пустой перечень и problem();
   * исходный файл остаётся до первого save. Файл не прочитан - пустой перечень, problem(), save() отказывает.
   */
  load(): ProjectsState {
    this.unreadable = false;
    this.fileProblems = new Map();
    let raw: Buffer;
    try {
      raw = fs.readFileSync(this.file);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === 'ENOENT') return { projects: [], lastProjectId: null };
      if (!code) throw error;
      this.unreadable = true;
      this.lastProblem = { kind: 'unreadable', detail: code };
      return { projects: [], lastProjectId: null };
    }
    let parsed: unknown;
    let reason: string | null;
    try {
      parsed = JSON.parse(raw.toString('utf8'));
      reason = shapeProblem(parsed);
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
      reason = error.message;
    }
    if (reason !== null) {
      this.lastProblem = { kind: 'corrupt', detail: reason, copy: this.keepCopy(raw) };
      return { projects: [], lastProjectId: null };
    }
    const state = parsed as Partial<ProjectsState>;
    let fallback: TrackerSettings | undefined;
    const projects = (state.projects ?? []).map(({ jira: stored, hosts: storedHosts, voiceHosts: storedVoice, ...p }) => {
      const jira = readJira(stored);
      const hosts = readHosts(storedHosts);
      const voiceHosts = (readHosts(storedVoice) ?? []).filter((h) => hosts?.includes(h));
      return {
        ...p,
        repos: Array.isArray(p.repos) ? [...new Set(p.repos.map((repo) => (typeof repo === 'string' ? canonicalRepo(repo) : repo)))] : p.repos,
        trackers: readTrackers((p as Partial<Project>).trackers) ?? { ...(fallback ??= this.defaults()) },
        ...(jira ? { jira } : {}),
        ...(hosts?.length ? { hosts } : {}),
        ...(voiceHosts.length ? { voiceHosts } : {}),
      };
    });
    const shared = sharedMains(projects, this.mainsFile);
    return { projects: projects.map((p) => this.withProjectFile(p, shared)), lastProjectId: state.lastProjectId ?? null };
  }

  /** Негодные файлы проектов последнего чтения: главный репозиторий и причина; проект в таком случае взят из записи воркспейса. */
  projectFileProblems(): { repo: string; problem: string }[] {
    return [...this.fileProblems].map(([repo, problem]) => ({ repo, problem }));
  }

  private withProjectFile(p: Project, shared: Set<string>): Project {
    const main = Array.isArray(p.repos) ? mainRepoOf(p, this.mainsFile) : null;
    if (!main || shared.has(main)) return p;
    const read = readProjectFile(main);
    if (read.kind === 'problem') {
      this.noteProblem(main, read.problem);
      return p;
    }
    return read.kind === 'ok' ? withFileFields(p, read.data) : p;
  }

  private noteProblem(repo: string, problem: string): void {
    this.fileProblems.set(repo, problem);
    if (this.warned.has(problem)) return;
    this.warned.add(problem);
    console.warn(`${problem}: проект «${repo}» взят из файла воркспейса`);
  }

  /** Замечание последнего чтения, пока приложение работает: после первого save файл заменён, а копия и замечание остаются. */
  problem(): ProjectsProblem | null {
    return this.lastProblem;
  }

  save(state: ProjectsState): void {
    if (this.unreadable) throw new Error(`Файл проектов не прочитан (${this.lastProblem?.detail}), запись затёрла бы его`);
    // Кнопки команд (фича 12) принадлежат своему каналу: интерфейс их не держит, а запись проектов их не теряет.
    const file = this.readFileObject();
    const own = Object.fromEntries(OWN_FIELDS.flatMap((field) => (file?.[field] === undefined ? [] : [[field, file[field]]])));
    const before = this.load();
    writeJsonAtomic(this.file, { ...state, ...own });
    this.syncProjectFiles(state, before);
  }

  // Общие поля уходят в файл проекта только при изменении: выбор проекта (lastProjectId) его не создаёт и не трогает.
  private syncProjectFiles(state: ProjectsState, before: ProjectsState): void {
    const errors: string[] = [];
    const shared = sharedMains(state.projects, this.mainsFile);
    for (const p of state.projects) {
      const main = mainRepoOf(p, this.mainsFile);
      if (!main || shared.has(main)) continue;
      const read = readProjectFile(main);
      if (read.kind === 'problem') {
        this.noteProblem(main, read.problem);
        continue;
      }
      const known = before.projects.find((x) => x.id === p.id) ?? (read.kind === 'ok' ? withFileFields(p, read.data) : undefined);
      if (known && sharedKey(known) === sharedKey(p)) continue;
      if (!fs.existsSync(main)) {
        console.warn(`Репозиторий ${main} не найден: файл проекта «${p.name}» не записан`);
        continue;
      }
      try {
        writeProjectFile(main, (data) => {
          data.name = p.name;
          data.description = p.description;
          data.trackers = { github: p.trackers.github, gitlab: p.trackers.gitlab };
          if (p.jira) data.jira = { enabled: p.jira.enabled, projects: p.jira.projects };
          else delete data.jira;
        });
      } catch (error) {
        errors.push(`проект «${p.name}»: ${(error as Error).message}`);
      }
    }
    if (errors.length) throw new ProjectFileError(`Файл проекта не записан (${errors.join('; ')}); перечень проектов сохранён в файле воркспейса`);
  }

  /** Исполняет fn так, будто текущий проект - названный; fn синхронна, выбор в окне не меняется. */
  within<T>(id: string, fn: () => T): T {
    if (!this.load().projects.some((p) => p.id === id)) throw new Error('Проекта уже нет в воркспейсе');
    this.scope = id;
    try {
      return fn();
    } finally {
      this.scope = null;
    }
  }

  /** Текущий проект - тот же выбор, что в окне: последний выбранный, иначе первый. */
  currentProject(): Project | null {
    const state = this.load();
    if (this.scope !== null) return state.projects.find((p) => p.id === this.scope) ?? null;
    return state.projects.find((p) => p.id === state.lastProjectId) ?? state.projects[0] ?? null;
  }

  /** Слой кнопок и действий текущего проекта; проектов нет - null. */
  layer(): ProjectLayer | null {
    const project = this.currentProject();
    if (!project) return null;
    const main = mainRepoOf(project, this.mainsFile);
    const read = main ? readProjectFile(main) : ({ kind: 'absent' } as const);
    const legacy = this.readFileObject()?.commands;
    const data = read.kind === 'ok' ? read.data : undefined;
    return {
      project,
      file: main ? projectFileOf(main) : null,
      commands: data && data.commands !== undefined ? data.commands : legacy,
      actions: data?.actions,
      ...(read.kind === 'problem' ? { problem: read.problem } : {}),
    };
  }

  /** Пишет разделы слоя одним атомарным файлом проекта; файла не было - в него идут и общие поля проекта. */
  saveLayer(patch: ProjectLayerPatch): void {
    const project = this.currentProject();
    if (!project) throw new Error('Проект не выбран');
    const main = mainRepoOf(project, this.mainsFile);
    if (!main) throw new Error(`У проекта «${project.name}» нет репозитория: файл проекта некуда записать`);
    writeProjectFile(main, (data) => {
      if (data.name === undefined) {
        const shared = withFileFields(project, {});
        data.name = shared.name;
        data.description = shared.description;
        data.trackers = { github: shared.trackers.github, gitlab: shared.trackers.gitlab };
        if (shared.jira) data.jira = { enabled: shared.jira.enabled, projects: shared.jira.projects };
      }
      if (patch.commands !== undefined) data.commands = patch.commands;
      if ('actions' in patch) {
        if (patch.actions === undefined) delete data.actions;
        else data.actions = patch.actions;
      }
    });
  }

  /** Раздел commands слоя текущего проекта; проекта нет или раздела нет - undefined. */
  loadCommands(): unknown {
    return this.layer()?.commands;
  }

  /** Пишет только раздел commands слоя; actions файла проекта остаётся. */
  saveCommands(commands: unknown[]): void {
    this.saveLayer({ commands });
  }

  private readFileObject(): Record<string, unknown> | null {
    try {
      const parsed: unknown = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
    } catch {
      return null;
    }
  }

  /** Копия байт повреждённого файла рядом с ним; существующие копии не перезаписываются. Те же байты - прежняя копия. */
  private keepCopy(raw: Buffer): string {
    if (this.copied?.equals(raw) && this.lastProblem?.copy) return this.lastProblem.copy;
    const target = keepCorruptCopy(this.file, raw, this.now());
    this.copied = raw;
    return target;
  }
}
