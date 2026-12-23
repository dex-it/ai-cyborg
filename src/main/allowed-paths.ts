import fs from 'node:fs';
import path from 'node:path';
import type { SearchReply, SearchRequest } from '../shared/search-pattern';
import type { DirEntry, WriteReply } from './files';
import { validateSearchRequest } from './search-args';

const OUTSIDE = 'Путь вне репозиториев проектов и каталогов сессий';

/** Путь лежит в каталоге или совпадает с ним: границей служит сегмент пути, поэтому `/repo-evil` не внутри `/repo`. */
export function isInside(child: string, root: string): boolean {
  const rel = path.relative(root, child);
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
}

/**
 * Путь из интерфейса принимается, только если он абсолютный и без сегментов `..`: ядро раскрывает `..` после символьной
 * ссылки иначе, чем нормализация строки, и `/repo/link/..` по строке лежал бы в `/repo`, а на деле - где угодно.
 */
function isPlainPath(value: unknown): value is string {
  return typeof value === 'string' && value !== '' && !value.includes('\0') && path.isAbsolute(value) && !value.split(/[\\/]/).includes('..');
}

function realpath(dir: string): string | null {
  try {
    return fs.realpathSync(dir);
  } catch {
    return null;
  }
}

/**
 * Корень, названный git, свой для dir, только если это ближайший каталог с `.git` над ним: `core.worktree` конфига
 * репозитория может назвать любой путь, а корень открывает чтение и запись. Сравнение по dev и ino: регистр имени на macOS.
 */
function isOwnRoot(dir: string, root: string): boolean {
  let current = realpath(dir);
  if (current === null) return false;
  while (!fs.existsSync(path.join(current, '.git'))) {
    const parent = path.dirname(current);
    if (parent === current) return false;
    current = parent;
  }
  try {
    const found = fs.statSync(current);
    const named = fs.statSync(root);
    return found.dev === named.dev && found.ino === named.ino;
  } catch {
    return false;
  }
}

/**
 * Каталоги, к которым главный процесс отвечает интерфейсу (ADR-0002, п.5): репозитории проектов, каталоги и cwd живых
 * сессий и каталоги, выданные явно (`grant`). Проверка строковая, символьные ссылки внутри каталога не раскрываются: дерево
 * и git ходят по ним так же, как сам репозиторий. Иначе написанный путь (`/tmp` и `/private/tmp`, регистр на macOS)
 * сравнивается по физическим путям.
 */
export class AllowedPaths {
  private readonly granted = new Set<string>();

  constructor(private readonly roots: () => string[]) {}

  /** Выдать каталог до конца работы приложения. Не абсолютный путь не выдаётся. */
  grant(dir: unknown): void {
    if (isPlainPath(dir)) this.granted.add(path.resolve(dir));
  }

  allows(value: unknown): value is string {
    if (!isPlainPath(value)) return false;
    const roots = [...this.roots().filter(isPlainPath), ...this.granted];
    if (roots.some((root) => isInside(value, root))) return true;
    const real = realpath(value);
    if (real === null) return false;
    return roots.some((root) => {
      const realRoot = realpath(root);
      return realRoot !== null && isInside(real, realRoot);
    });
  }

  /** Отказ для канала: путь вне разрешённых каталогов (в том же стиле ошибок, что у соседних каналов). */
  assert(value: unknown): asserts value is string {
    if (!this.allows(value)) throw new Error(OUTSIDE);
  }

  /**
   * Физический путь файла из интерфейса: символьная ссылка судится по цели, поэтому цель вне разрешённых каталогов - отказ.
   * Бит, хэш и ключ одобрения берутся у файла, на который ссылка указывает.
   */
  realInside(value: unknown): string {
    this.assert(value);
    const real = realpath(value);
    if (real === null) throw new Error('Файл не найден');
    const roots = [...this.roots().filter(isPlainPath), ...this.granted].map(realpath);
    if (!roots.some((root) => root !== null && isInside(real, root))) throw new Error(OUTSIDE);
    return real;
  }

  /** Раскрывается только родитель: в корзину идёт сама ссылка, а не её цель. */
  trashTarget(value: unknown): string {
    this.assert(value);
    const parent = realpath(path.dirname(value));
    if (parent === null) throw new Error('Файл не найден');
    const target = path.join(parent, path.basename(value));
    const roots = [...this.roots().filter(isPlainPath), ...this.granted].map(realpath).filter((r): r is string => r !== null);
    if (roots.some((root) => root === target)) throw new Error('Корень проекта или сессии не удаляется');
    if (!roots.some((root) => isInside(target, root))) throw new Error(OUTSIDE);
    if (target.split(path.sep).includes('.git')) throw new Error('В каталоге .git удалять нельзя');
    try {
      fs.lstatSync(target);
    } catch {
      throw new Error('Файл не найден');
    }
    return target;
  }

  /** Запись сверяет раскрытый путь: символьная ссылка в репозитории иначе дала бы перезаписать файл где угодно. */
  assertWritable(value: unknown): asserts value is string {
    const real = this.realInside(value);
    if (!MARKDOWN.test(value as string) || !MARKDOWN.test(real)) throw new Error('Править можно только Markdown');
    if (real.split(path.sep).includes('.git')) throw new Error('В каталог .git писать нельзя');
  }
}

export const MARKDOWN = /\.(md|markdown)$/i;

export interface PathHandlerDeps {
  searchText: (request: SearchRequest) => Promise<SearchReply>;
  searchChanges: (request: SearchRequest) => Promise<SearchReply>;
  allowed: AllowedPaths;
  /** Каталоги и cwd живых сессий. */
  liveDirs: () => string[];
  listDir: (dir: string) => Promise<DirEntry[]>;
  listFiles: (root: string) => Promise<string[]>;
  readTextFile: (file: string) => Promise<{ content?: string; error?: string }>;
  writeTextFile: (file: string, content: string, base: string, force: boolean) => Promise<WriteReply>;
  gitRoot: (dir: string) => Promise<string | null>;
  gitBranch: (root: string) => Promise<string | null>;
  gitStatus: (root: string) => Promise<Record<string, string>>;
  gitHeadContent: (file: string) => Promise<string | null>;
}

/** Обработчики каналов fs:* и git:* над путём из интерфейса: каждый сперва проверяет путь. */
export function createPathHandlers(deps: PathHandlerDeps) {
  const allowed: AllowedPaths = deps.allowed;
  /** Форма аргумента и путь корня проверяются до git. */
  const searchRequest = (request: unknown): SearchRequest => {
    const valid = validateSearchRequest(request);
    if (!valid) throw new Error('Некорректные аргументы поиска');
    allowed.assert(valid.root);
    return valid;
  };
  return {
    list(dir: unknown) {
      allowed.assert(dir);
      return deps.listDir(dir);
    },
    files(root: unknown) {
      allowed.assert(root);
      return deps.listFiles(root);
    },
    /** Поиск по содержимому файлов корня. */
    searchText(request: unknown) {
      return deps.searchText(searchRequest(request));
    },
    /** Поиск по изменениям корня против HEAD. */
    searchChanges(request: unknown) {
      return deps.searchChanges(searchRequest(request));
    },
    read(file: unknown) {
      allowed.assert(file);
      return deps.readTextFile(file);
    },
    /** Правка Markdown из просмотрщика: base - содержимое, от которого шла правка, force - перезаписать вопреки расхождению. */
    write(request: unknown) {
      const { file, content, base, force } = (request ?? {}) as Record<string, unknown>;
      if (typeof content !== 'string' || typeof base !== 'string' || (force !== undefined && typeof force !== 'boolean')) {
        throw new Error('Некорректная запись файла');
      }
      allowed.assertWritable(file);
      return deps.writeTextFile(file, content, base, force === true);
    },
    /** Корень каталога сессии (в том числе ушедшей из репозиториев проекта) разрешается тут же: дерево покажет его. */
    async root(dir: unknown) {
      allowed.assert(dir);
      const root = await deps.gitRoot(dir);
      // Чужой корень не отдаётся и без сессии: диалог выбора каталога сохранил бы его репозиторием проекта.
      if (root === null || !isOwnRoot(dir, root)) return null;
      if (deps.liveDirs().includes(dir)) allowed.grant(root);
      return root;
    },
    branch(root: unknown) {
      allowed.assert(root);
      return deps.gitBranch(root);
    },
    status(root: unknown) {
      allowed.assert(root);
      return deps.gitStatus(root);
    },
    headContent(file: unknown) {
      allowed.assert(file);
      return deps.gitHeadContent(file);
    },
    /** Каталог, выбранный пользователем в диалоге: до сохранения проекта интерфейс спрашивает про него git. */
    picked(dir: string | null): string | null {
      allowed.grant(dir);
      return dir;
    },
  };
}
