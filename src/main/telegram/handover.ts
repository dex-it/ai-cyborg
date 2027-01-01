import fs from 'node:fs';
import { writeJsonAtomic } from '../jsonfile.ts';

/** Сколько ждать, пока бота возьмёт окно, в которое перешёл человек; дальше он ничей. */
export const HANDOVER_MS = 30_000;

/** Воркспейсы этого компьютера глазами бота. */
export interface WorkspacePort {
  /** Недавние воркспейсы, файлы. */
  recent(): string[];
  exists(file: string): boolean;
  isOpen(file: string): boolean;
  /** Открыть окно с воркспейсом; строка - почему не вышло. */
  open(file: string): Promise<string | null>;
}

export interface Seat {
  file: string;
  name: string;
  here: boolean;
  open: boolean;
}

/** Переход бота между воркспейсами для общей темы. */
export interface Seats {
  readonly here: { file: string; name: string };
  /** silent - открытых окон, где бот выключен: их названия в Telegram не уходят. */
  list(): { seats: Seat[]; silent: number };
  /** Ответ на нажатие. */
  go(file: string): Promise<string>;
}

/** Как бот оказался у этого окна: asked - человек перешёл сюда, refused - имя воркспейса, который бота не взял. */
export interface Arrival {
  asked: boolean;
  refused?: string;
}

/** Просьба отдать бота названному воркспейсу: лежит в общих данных, пока тот его не возьмёт. */
export class Handover {
  constructor(private readonly file: string) {}

  /** Файл воркспейса, которому уходит бот; null - просьбы нет либо она устарела. */
  target(): string | null {
    try {
      const { to, at } = JSON.parse(fs.readFileSync(this.file, 'utf8')) as { to?: unknown; at?: unknown };
      const age = typeof at === 'number' ? Date.now() - at : Infinity;
      return typeof to === 'string' && age >= 0 && age < HANDOVER_MS ? to : null;
    } catch {
      return null;
    }
  }

  ask(to: string): void {
    writeJsonAtomic(this.file, { to, at: Date.now() }, 0o600);
  }

  clear(): void {
    fs.rmSync(this.file, { force: true });
  }
}
