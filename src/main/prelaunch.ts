import fs from 'node:fs';
import path from 'node:path';
import { MAX_TEXT_BYTES } from '../shared/env-vars.ts';
import type { ActionApprovals } from './action-approvals.ts';
import { keepCorruptCopy, writeJsonAtomic } from './jsonfile.ts';
import { canonicalRepo } from './projects.ts';

/** Готовая команда direnv: ошибка direnv (например, неразрешённый .envrc) становится ошибкой команды, а `eval "$(…)"` её проглотил бы. */
export const direnvCommand = (shell: string): string => `e=$(direnv export ${path.basename(shell) === 'zsh' ? 'zsh' : 'bash'}) && eval "$e"`;

/** Команды перед запуском Claude по проектам. Лежат в каталоге данных, а не в файле воркспейса: чужой воркспейс не должен приносить исполняемое. */
export class PrelaunchStore {
  readonly file: string;

  constructor(file: string) {
    this.file = file;
  }

  // Нечитаемый файл - исключение, а не «команды нет»: сессия молча ушла бы не к тому провайдеру.
  private read(): Record<string, string> {
    let raw: string;
    try {
      raw = fs.readFileSync(this.file, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {};
      throw error;
    }
    let data: unknown;
    try {
      data = JSON.parse(raw);
    } catch {
      data = null;
    }
    if (typeof data !== 'object' || data === null || Array.isArray(data) || Object.values(data).some((v) => typeof v !== 'string')) {
      throw new Error(`Файл команд перед запуском Claude повреждён: ${this.file}. Сохраните команду в «Настройки → Окружение» заново`);
    }
    return data as Record<string, string>;
  }

  of(projectId: string): string {
    const all = this.read();
    return Object.hasOwn(all, projectId) ? all[projectId] : '';
  }

  /** Пустая команда снимает запись; повреждённый файл перед перезаписью копируется рядом. */
  set(projectId: string, command: unknown): void {
    if (typeof command !== 'string') throw new Error('Некорректная команда');
    if (command.includes('\0')) throw new Error('Команда содержит NUL');
    if (Buffer.byteLength(command) > MAX_TEXT_BYTES) throw new Error('Команда длиннее 64 КиБ');
    let all: Record<string, string>;
    try {
      all = this.read();
    } catch {
      keepCorruptCopy(this.file, fs.readFileSync(this.file), new Date(), 0o600);
      all = {};
    }
    if (command.trim()) all[projectId] = command;
    else delete all[projectId];
    writeJsonAtomic(this.file, all, 0o600);
  }
}

/** Где команда выполнится: номер проекта приходит из файла воркспейса, и чужой файл может назвать тот же. */
export interface PrelaunchPlace {
  name: string;
  workspace: string;
  repos: string[];
}

export type PrelaunchAnswer = 'run' | 'skip' | 'cancel';

const REFUSED = 'Запуск отменён: команда перед запуском Claude не подтверждена для этого воркспейса';
const SHOWN_COMMAND = 1000;
const SHOWN_REPOS = 10;

/** Имя и пути взяты из чужого файла: перенос строки и знаки направления подделали бы текст вопроса. */
const oneLine = (text: string): string => text.replace(/[\p{Cc}\u2028\u2029\u200e\u200f\u202a-\u202e\u2066-\u2069]/gu, '?').slice(0, 500);

export function prelaunchDialog(command: string, place: PrelaunchPlace): { message: string; detail: string; buttons: string[]; defaultId: number; cancelId: number } {
  const rest = place.repos.length - SHOWN_REPOS;
  return {
    message: 'Выполнить команду перед запуском Claude?',
    detail: [
      'Команда сохранена на этом компьютере, но для этого воркспейса с такими репозиториями ещё не подтверждена.',
      '',
      `Команда: ${command.length > SHOWN_COMMAND ? `${command.slice(0, SHOWN_COMMAND)}… (показана не вся)` : command}`,
      `Проект: ${oneLine(place.name)}`,
      `Воркспейс: ${oneLine(place.workspace)}`,
      'Репозитории:',
      ...place.repos.slice(0, SHOWN_REPOS).map((repo) => `  ${oneLine(repo)}`),
      ...(rest > 0 ? [`  и ещё ${rest}`] : []),
      '',
      'Команда выполнится в каталоге сессии с правами вашего пользователя и может запустить файлы из него. Если воркспейс или репозитории вам незнакомы, не выполняйте её.',
    ].join('\n'),
    buttons: ['Отмена', 'Выполнить', 'Запустить без команды'],
    defaultId: 0,
    cancelId: 0,
  };
}

/** Команда выполняется только там, где её подтвердил человек: сохранением в настройках либо ответом на вопрос. */
export class PrelaunchGate {
  private readonly answers = new Map<string, 'run' | 'skip'>();
  private readonly asking = new Map<string, Promise<void>>();

  constructor(
    private readonly store: PrelaunchStore,
    private readonly approvals: ActionApprovals,
    private readonly place: (projectId: string) => PrelaunchPlace | null,
    private readonly ask: (command: string, place: PrelaunchPlace) => Promise<PrelaunchAnswer>,
  ) {}

  private state(projectId: string): { command: string; place: PrelaunchPlace; key: string; answer?: 'run' | 'skip' } | null {
    const command = this.store.of(projectId);
    if (!command) return null;
    const found = this.place(projectId);
    if (!found) throw new Error(REFUSED);
    const place = { ...found, repos: [...new Set(found.repos.map(canonicalRepo))].sort() };
    const key = JSON.stringify([projectId, place.workspace, place.repos, command]);
    return { command, place, key, answer: this.approvals.has(key) ? 'run' : this.answers.get(key) };
  }

  // Сбой записи подтверждения не мешает запуску: ответ держится до закрытия Cyborg.
  private approve(key: string): void {
    if (!this.approvals.approve([key])) this.answers.set(key, 'run');
  }

  save(projectId: string, command: unknown): void {
    this.store.set(projectId, command);
    const state = this.state(projectId);
    if (state) this.approve(state.key);
  }

  /** Вопрос до запуска сессии; отказ - исключение. Одновременные запуски ждут один вопрос. */
  async ready(projectId: string): Promise<void> {
    const state = this.state(projectId);
    if (!state || state.answer) return;
    const { command, place, key } = state;
    let pending = this.asking.get(key);
    if (!pending) {
      pending = this.ask(command, place)
        .then((answer) => {
          if (answer === 'cancel') throw new Error(REFUSED);
          if (answer === 'run') this.approve(key);
          else this.answers.set(key, 'skip');
        })
        .finally(() => this.asking.delete(key));
      this.asking.set(key, pending);
    }
    await pending;
  }

  /** Команда для запуска в cwd; место сменилось после вопроса либо вопроса не было - отказ, а не запуск. */
  command(projectId: string, cwd: string): string {
    const state = this.state(projectId);
    if (!state) return '';
    if (!state.answer || !state.place.repos.includes(canonicalRepo(cwd))) throw new Error(REFUSED);
    if (state.answer === 'skip') return '';
    return state.command;
  }
}
