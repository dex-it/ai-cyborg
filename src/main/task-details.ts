import { enc, firstLine, interpret, taskKey, taskUrl, validateListArgs, validateOpenArgs, validateRef, type CliRunner, type TaskRef, type TasksResult } from './trackers';

export type TaskDetailsResult = { description: string } | { error: string };

const SELECTIONS_KEPT = 8;

export function validateTaskDetailsArgs(selection: unknown, ref: unknown): { selection: number; ref: TaskRef } | null {
  if (typeof selection !== 'number' || !Number.isSafeInteger(selection) || selection < 1) return null;
  const valid = validateRef(ref);
  return valid ? { selection, ref: valid } : null;
}

/**
 * Описание задачи запрашивается только по задаче, которую главный процесс сам вернул в списке: так токен glab
 * не уходит на хост вне источников проекта.
 */
export class TaskDetailsService {
  private seq = 0;
  private readonly selections = new Map<number, Map<string, TaskRef>>();
  // Сессия задачи живёт дольше выборки: её описание берётся по любой задаче, которую главный процесс отдавал за этот запуск.
  private readonly seen = new Map<string, TaskRef>();

  constructor(private readonly run: CliRunner) {}

  remember(result: TasksResult): TasksResult {
    const id = ++this.seq;
    this.selections.set(
      id,
      new Map(result.tasks.map((t) => [t.key, { kind: t.kind, host: t.host, path: t.path, number: t.number }])),
    );
    for (const [key, ref] of this.selections.get(id)!) this.seen.set(key, ref);
    while (this.selections.size > SELECTIONS_KEPT) this.selections.delete(this.selections.keys().next().value!);
    return { ...result, selection: id };
  }

  async details(selection: number, ref: TaskRef): Promise<TaskDetailsResult> {
    const stored = this.selections.get(selection)?.get(taskKey(ref));
    if (!stored) return { error: 'задача не из текущей выборки: нажмите «Обновить»' };
    return this.fetch(stored);
  }

  async sessionDetails(ref: TaskRef): Promise<TaskDetailsResult> {
    const stored = this.seen.get(taskKey(ref));
    if (!stored) return { error: 'задачи не было в списках этого запуска' };
    return this.fetch(stored);
  }

  private fetch(stored: TaskRef): Promise<TaskDetailsResult> {
    return fetchDescription(this.run, stored, 'task');
  }
}

/** Описание задачи или MR; ссылку вызывающий берёт только из списка, который сам получил. */
export async function fetchDescription(run: CliRunner, ref: TaskRef, what: 'task' | 'mr'): Promise<TaskDetailsResult> {
  try {
    const res =
      ref.kind === 'github'
        ? await run('gh', ['api', '--hostname', 'github.com', '--jq', '{body}', `repos/${ref.path}/${what === 'mr' ? 'pulls' : 'issues'}/${ref.number}`])
        : await run('glab', ['api', '--hostname', ref.host, `projects/${enc(ref.path)}/${what === 'mr' ? 'merge_requests' : 'issues'}/${ref.number}`]);
    const out = interpret(ref.kind, res, null);
    if (!('values' in out)) return { error: out.error ?? 'трекер не ответил' };
    const value = out.values[0] as Record<string, unknown> | undefined;
    const text = ref.kind === 'github' ? value?.body : value?.description;
    return { description: typeof text === 'string' ? text : '' };
  } catch (error) {
    return { error: firstLine((error as Error).message) };
  }
}

/** Обработчики каналов задач без electron: проверка аргументов и выдача номера выборки живут здесь, main.ts только регистрирует их. */
export function createTaskHandlers(
  trackers: { list(projectId: string, assignedToMe: boolean, tracked: TaskRef[], recheck: boolean): Promise<TasksResult> },
  details: TaskDetailsService,
  openExternal: (url: string) => Promise<void>,
) {
  return {
    list(projectId: unknown, assignedToMe: unknown, tracked: unknown, recheck: unknown): Promise<TasksResult> {
      const args = validateListArgs(projectId, assignedToMe, tracked, recheck);
      if (!args) throw new Error('Некорректные аргументы tasks:list');
      return trackers.list(args.projectId, args.assignedToMe, args.tracked, args.recheck).then((r) => details.remember(r));
    },
    details(selection: unknown, ref: unknown): Promise<TaskDetailsResult> {
      const args = validateTaskDetailsArgs(selection, ref);
      if (!args) throw new Error('Некорректные аргументы tasks:details');
      return details.details(args.selection, args.ref);
    },
    sessionDetails(ref: unknown): Promise<TaskDetailsResult> {
      const valid = validateRef(ref);
      if (!valid) throw new Error('Некорректные аргументы tasks:sessionDetails');
      return details.sessionDetails(valid);
    },
    async open(arg: unknown): Promise<{ error?: string }> {
      const ref = validateOpenArgs(arg);
      if (!ref) throw new Error('Некорректные аргументы tasks:open');
      try {
        await openExternal(taskUrl(ref));
        return {};
      } catch (error) {
        return { error: firstLine((error as Error).message) || 'браузер не открылся' };
      }
    },
  };
}
