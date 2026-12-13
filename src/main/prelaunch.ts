import fs from 'node:fs';
import path from 'node:path';
import { MAX_TEXT_BYTES } from '../shared/env-vars.ts';
import { keepCorruptCopy, writeJsonAtomic } from './jsonfile.ts';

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
      throw new Error(`Файл команд перед запуском Claude повреждён: ${this.file}. Сохраните команду в окне «Окружение» заново`);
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
