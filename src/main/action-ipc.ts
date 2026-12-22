import { SessionRefs } from './action-values';
import { taskUrl, validateRef } from './trackers';

// Каналы действий главного процесса (FR-22014, NFR-22002): окно шлёт только место, подпись, строку и номера.
export type Handler = (event: unknown, ...args: unknown[]) => unknown;
export interface IpcLike {
  handle(channel: string, fn: Handler): void;
}

export interface ActionChannelsDeps {
  approved(text: string): boolean;
  menu(req: unknown): Promise<string | null>;
  run(req: unknown): Promise<unknown>;
  jobs: { list(): unknown; stop(id: number): void; close(id: number): void };
}

/** Каналы действий. Канала, который принимал бы от окна ссылки {task} и {pr} сессии, нет: их ставит session:create (NFR-22002). */
export function registerActionChannels(ipc: IpcLike, deps: ActionChannelsDeps): void {
  ipc.handle('actions:approved', (_event, texts) => {
    if (!Array.isArray(texts) || texts.length > 200 || texts.some((t) => typeof t !== 'string')) throw new Error('Некорректные аргументы actions:approved');
    return (texts as string[]).map((t) => deps.approved(t));
  });
  ipc.handle('actions:menu', (_event, req) => deps.menu(req));
  ipc.handle('actions:run', (_event, req) => deps.run(req));
  ipc.handle('actions:jobs', () => deps.jobs.list());
  ipc.handle('actions:stop', (_event, id) => {
    if (typeof id === 'number') deps.jobs.stop(id);
  });
  ipc.handle('actions:close', (_event, id) => {
    if (typeof id === 'number') deps.jobs.close(id);
  });
}

/** Ссылки сессии из её начала в session:create: {task} и {pr} (FR-12003). Задача приходит ссылкой TaskRef, а не адресом. */
export function noteStartRefs(refs: SessionRefs, id: number, start: unknown): void {
  if (typeof start !== 'object' || start === null) return;
  const task = validateRef((start as { task?: unknown }).task);
  const found = refs.fromStart(task ? { ...start, task: { url: taskUrl(task) } } : start);
  if (found) refs.set(id, found);
}

export interface SessionStartDeps {
  /** Первое сообщение по записи и строке дерева (раннер); отказ подстановки - исключение. */
  firstMessage(action: unknown): Promise<string>;
  /** Текст кнопки запуска задачи или MR (validateSessionStart). */
  prompt(start: unknown): string | null;
  create(prompt: string): number;
  refs: SessionRefs;
}

/** Хвост session:create для старта с текстом: сперва первое сообщение (отказ - сессии нет), затем сессия, затем её {task} и {pr}. */
export async function startSession(deps: SessionStartDeps, start: object): Promise<number> {
  const prompt = 'action' in start ? await deps.firstMessage((start as { action: unknown }).action) : deps.prompt(start);
  if (!prompt) throw new Error('Некорректный старт сессии');
  const id = deps.create(prompt);
  noteStartRefs(deps.refs, id, start);
  return id;
}

/** Корни строки для сессии - те же, что у её дерева: репозитории, --add-dir и корень git её cwd; сам cwd - только вне git (NFR-22002). */
export function sessionRowRoots(repos: readonly string[], dirs: readonly string[], cwd: string | null, top: string | null): string[] {
  return [...new Set([...repos, ...dirs, ...(top ? [top] : cwd ? [cwd] : [])])];
}
