// Файлы воркспейса и фильтры окон выбора - те же, что у приложения в корне репозитория (ADR-0014): новые воркспейсы
// получают `.cyws`, прежние `.json` по-прежнему открываются, пункта «все файлы» нет.

import fs from 'node:fs';
import path from 'node:path';
import { PRIVATE_FILE_MODE, RecentWorkspaces, writeFileAtomic } from '@cyborg-harness/core';

export const WORKSPACE_EXT = '.cyws';
const PREVIOUS_EXT = '.cyborg.json';

const CURRENT = { name: 'Воркспейс Cyborg (*.cyws)', extensions: ['cyws'] };

/** «Открыть…»: новое расширение первым и по умолчанию, прежнее вторым. */
export const OPEN_FILTERS = [CURRENT, { name: 'Прежний воркспейс (*.json)', extensions: ['json'] }];

/** «Создать…»: только `.cyws`. */

export const defaultWorkspaceFile = (home: string): string => path.join(home, `workspace${WORKSPACE_EXT}`);

/** Причина, по которой такой файл создавать нельзя: поле пути человек правит руками. */
export function newWorkspaceProblem(file: string): string | undefined {
  return path.extname(file).toLowerCase() === WORKSPACE_EXT ? undefined : `Файл воркспейса должен иметь расширение ${WORKSPACE_EXT}`;
}

/** `argv` - аргументы, в которых `--workspace` в любой форме заменён одним `--workspace=<полный путь>`. */
export interface WorkspaceArg {
  readonly argv: string[];
  readonly file?: string;
  readonly error?: string;
}

/**
 * `--workspace <файл>` и `--workspace=<файл>`, относительный путь - от `cwd`. Перезапуск и новое окно ядра узнают только форму
 * с «=»: без замены старый путь остался бы в аргументах и перебил бы новый.
 */
export function readWorkspaceArg(argv: readonly string[], cwd: string): WorkspaceArg {
  const rest: string[] = [];
  let at = -1;
  let value: string | undefined;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] as string;
    const spaced = arg === '--workspace';
    if (!spaced && !arg.startsWith('--workspace=')) {
      rest.push(arg);
      continue;
    }
    const next = argv[i + 1];
    const found = spaced ? (next === undefined || next.startsWith('--') ? '' : next) : arg.slice('--workspace='.length);
    if (spaced && found !== '') i++;
    if (at === -1) {
      at = rest.length;
      value = found;
    }
  }
  if (value === undefined) return { argv: rest };
  if (value === '') return { argv: rest, error: '--workspace без пути к файлу' };
  const file = path.resolve(cwd, value);
  if (isDirectory(file)) return { argv: rest, error: `Это каталог, а не файл воркспейса: ${file}` };
  rest.splice(at, 0, `--workspace=${file}`);
  return { argv: rest, file };
}

/** `exists` - файл уже есть и не тронут: окно предлагает открыть именно его. */
export type Created = { readonly file: string } | { readonly exists: string } | { readonly error: string };

/** Проверка главного процесса повторяет проверку окна (FR-1030); `wx` закрывает и гонку между проверкой и записью. */
export function createWorkspaceFile(raw: unknown): Created {
  const { name, file } = (typeof raw === 'object' && raw !== null ? raw : {}) as { name?: unknown; file?: unknown };
  if (typeof name !== 'string' || !name.trim()) return { error: 'Нужно имя воркспейса' };
  if (typeof file !== 'string' || !file.trim()) return { error: 'Нужен файл воркспейса' };
  if (!path.isAbsolute(file)) return { error: 'Нужен полный путь' };
  const target = path.normalize(file.trim());
  const problem = newWorkspaceProblem(target);
  if (problem !== undefined) return { error: problem };
  if (!isDirectory(path.dirname(target))) return { error: 'Папка не существует' };
  try {
    fs.writeFileSync(target, '{}\n', { flag: 'wx', mode: PRIVATE_FILE_MODE });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') return { exists: target };
    return { error: `Не удалось записать файл: ${(error as Error).message}` };
  }
  return { file: target };
}

const isDirectory = (dir: string): boolean => fs.statSync(dir, { throwIfNoEntry: false })?.isDirectory() === true;

const openDirFile = (userData: string): string => path.join(userData, 'workspace-open-dir.json');

/** Каталог, с которого начинается выбор файла воркспейса: где выбран прошлый, иначе каталог последнего из «Недавних». */
export function readOpenDir(userData: string, recent: readonly string[]): string | undefined {
  let dir: unknown;
  try {
    dir = (JSON.parse(fs.readFileSync(openDirFile(userData), 'utf8')) as { dir?: unknown } | null)?.dir;
  } catch {
    dir = undefined;
  }
  if (typeof dir === 'string' && path.isAbsolute(dir) && isDirectory(dir)) return dir;
  return recent.map((file) => path.dirname(file)).find(isDirectory);
}

export function rememberOpenDir(userData: string, file: string): void {
  try {
    writeFileAtomic(openDirFile(userData), `${JSON.stringify({ dir: path.dirname(file) })}\n`, { mode: PRIVATE_FILE_MODE });
  } catch {
    // Как и «Недавние» - удобство, открытие не блокирует.
  }
}

const newMarkFile = (userData: string): string => path.join(userData, 'new-workspace.json');

/** Только что созданный воркспейс: открывшее его окно один раз предложит первый проект. Метка живёт в файле, потому что открытие - новый процесс. */
export function markNewWorkspace(userData: string, file: string): void {
  writeFileAtomic(newMarkFile(userData), `${JSON.stringify({ file })}\n`, { mode: PRIVATE_FILE_MODE });
}

export function takeNewWorkspace(userData: string, file: string): boolean {
  try {
    const { file: marked } = JSON.parse(fs.readFileSync(newMarkFile(userData), 'utf8')) as { file?: unknown };
    if (typeof marked !== 'string' || fs.realpathSync(marked) !== fs.realpathSync(file)) return false;
    fs.rmSync(newMarkFile(userData));
    return true;
  } catch {
    return false;
  }
}

/** Формат и замок приложения из корня другие: открытый здесь файл оно держало бы одновременно с ядром и стёрло бы его настройки. */
export function foreignWorkspaceProblem(file: string): string | undefined {
  let doc: unknown;
  try {
    doc = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    // Нет файла или он не разобран: об этом скажет ядро.
    return undefined;
  }
  if (typeof doc !== 'object' || doc === null || !Array.isArray((doc as { projects?: unknown }).projects)) return undefined;
  return `«${path.basename(file)}» - воркспейс прежнего Cyborg. Это приложение его не читает, проекты из него не переносятся. Создайте новый воркспейс или откройте другой файл.`;
}

/** Воркспейс запуска без аргументов; `undefined` - первый запуск (FR-1030): открывать нечего, пропавший и файл прежнего Cyborg пропускаются. */
export function startupWorkspace(recent: readonly string[], userData: string, home: string): string | undefined {
  // Прежняя сборка заводила первый воркспейс в каталоге данных.
  const previous = path.join(userData, `workspace${PREVIOUS_EXT}`);
  const candidates = [...recent, ...(fs.existsSync(previous) ? [previous] : []), defaultWorkspaceFile(home)];
  return candidates.find((file) => fs.existsSync(file) && foreignWorkspaceProblem(file) === undefined);
}

/** Ядро начинает заголовок с имени файла воркспейса; под замком экрана имени в нём нет. */
export function windowTitle(title: string, file: string | undefined): string {
  if (file === undefined) return title;
  const base = path.basename(file);
  const ext = [WORKSPACE_EXT, PREVIOUS_EXT].find((e) => base.toLowerCase().endsWith(e) && base.length > e.length) ?? path.extname(base);
  return title.startsWith(`${base} - `) ? base.slice(0, base.length - ext.length) + title.slice(base.length) : title;
}

/** `restarts` открывает по пути только файл из «Недавних»; выбранный держится в памяти, чтобы отказ не менял следующий запуск. */
export class OpenableWorkspaces extends RecentWorkspaces {
  readonly #picked = new Set<string>();

  pick(file: string): string {
    const real = fs.realpathSync(file);
    this.#picked.add(real);
    return real;
  }

  override list(): string[] {
    return [...super.list(), ...this.#picked];
  }
}
