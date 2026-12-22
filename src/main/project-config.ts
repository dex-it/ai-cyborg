import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const PROJECT_DIR = '.cyborg';
export const PROJECT_FILE = 'project.json';

export const projectFileOf = (repo: string): string => path.join(repo, PROJECT_DIR, PROJECT_FILE);

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

interface LocalData {
  mains: Record<string, string>;
}

// Отметка главного репозитория хранится у Cyborg, не в репозитории (D-47).
export function readLocal(file: string): LocalData {
  try {
    const raw: unknown = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (isRecord(raw) && isRecord(raw.mains)) {
      return { mains: Object.fromEntries(Object.entries(raw.mains).filter((e): e is [string, string] => typeof e[1] === 'string')) };
    }
  } catch {
    // файла нет или он негоден: отметок нет
  }
  return { mains: {} };
}

/** Главный репозиторий для файла проекта: отметка, если она есть и входит в repos, иначе первый репозиторий. */
export function mainRepoOf(project: { id: string; repos: string[] }, localFile?: string): string | null {
  const repos = project.repos.filter((r): r is string => typeof r === 'string');
  const mark = localFile ? readLocal(localFile).mains[project.id] : undefined;
  return mark && repos.includes(mark) ? mark : (repos[0] ?? null);
}

export type ProjectFileRead = { kind: 'absent' } | { kind: 'ok'; data: Record<string, unknown> } | { kind: 'problem'; problem: string };

// Ссылка в .cyborg или на project.json увела бы чтение и запись за пределы репозитория.
function symlinkIn(repo: string): string | null {
  for (const p of [path.join(repo, PROJECT_DIR), projectFileOf(repo)]) {
    try {
      if (fs.lstatSync(p).isSymbolicLink()) return p;
    } catch {
      // звена нет: ссылкой оно быть не может
    }
  }
  return null;
}

/** Файл проекта репозитория: нет - absent; ссылка, не прочитан, не JSON или не версия 1 - problem, файл не трогается. */
export function readProjectFile(repo: string): ProjectFileRead {
  const file = projectFileOf(repo);
  const link = symlinkIn(repo);
  if (link) return { kind: 'problem', problem: `${link} - символьная ссылка, файл проекта не читается` };
  let text: string;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR') return { kind: 'absent' };
    return { kind: 'problem', problem: `Файл проекта ${file} не прочитан (${code ?? (error as Error).message})` };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    return { kind: 'problem', problem: `Файл проекта ${file} не разобран (${(error as Error).message})` };
  }
  if (!isRecord(parsed)) return { kind: 'problem', problem: `Файл проекта ${file}: нужен объект { "version": 1, ... }` };
  if (parsed.version !== 1) return { kind: 'problem', problem: `Файл проекта ${file}: версия ${JSON.stringify(parsed.version)} не поддерживается, нужна 1` };
  return { kind: 'ok', data: parsed };
}

const ORDER = ['version', 'name', 'description', 'trackers', 'jira', 'commands', 'actions'];

/** Читает файл проекта (нет - { version: 1 }), даёт change его поправить и пишет атомарно; негодный файл и ссылки - исключение, репозитория без каталога это тоже касается. */
export function writeProjectFile(repo: string, change: (data: Record<string, unknown>) => void): void {
  const read = readProjectFile(repo);
  if (read.kind === 'problem') throw new Error(`${read.problem}: исправьте его, запись не выполнена`);
  const data: Record<string, unknown> = read.kind === 'ok' ? { ...read.data } : { version: 1 };
  change(data);
  const ordered = Object.fromEntries([...ORDER.filter((k) => data[k] !== undefined), ...Object.keys(data).filter((k) => !ORDER.includes(k))].map((k) => [k, data[k]]));
  const dir = path.join(repo, PROJECT_DIR);
  if (!fs.statSync(repo).isDirectory()) throw new Error(`Репозиторий ${repo} не каталог`);
  fs.mkdirSync(dir, { recursive: true });
  if (fs.realpathSync(dir) !== path.join(fs.realpathSync(repo), PROJECT_DIR)) throw new Error(`${PROJECT_DIR} ведёт за пределы репозитория: запись не выполнена`);
  // wx не идёт по ссылке: подложенный в репозиторий временный файл не принимается.
  const tmp = `${projectFileOf(repo)}.${randomBytes(6).toString('hex')}.tmp`;
  try {
    fs.writeFileSync(tmp, JSON.stringify(ordered, null, 2) + '\n', { flag: 'wx' });
    fs.renameSync(tmp, projectFileOf(repo));
  } catch (error) {
    fs.rmSync(tmp, { force: true });
    throw error;
  }
}
