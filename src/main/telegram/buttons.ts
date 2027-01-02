import { randomBytes } from 'node:crypto';

export interface Key {
  text: string;
  data?: string;
  url?: string;
}

export interface Press {
  /** Сообщение, под которым кнопка. */
  message: number;
  thread?: number;
}

type Action = (press: Press) => void | string | Promise<void | string>;

interface Entry {
  action: Action;
  group: ButtonGroup;
  keep: boolean;
}

const MAX_BUTTONS = 3000;

/** Начало callback_data у «Показать полностью»: о её устаревании говорится иначе. */
export const FULL_PREFIX = 'f.';

/** Кнопки живут в памяти: после перезапуска Cyborg ни одна прежняя не исполнится. */
export class Buttons {
  private readonly entries = new Map<string, Entry>();

  group(): ButtonGroup {
    return new ButtonGroup(this.entries);
  }

  isLive(data: string): boolean {
    return this.entries.has(data);
  }

  /** null - кнопка неактуальна. Действие одноразовой группы снимает её до исполнения: двойное нажатие не повторит его. */
  take(data: string): Action | null {
    const entry = this.entries.get(data);
    if (!entry) return null;
    if (!entry.keep) entry.group.close();
    return entry.action;
  }
}

/** Кнопки одного запроса: решён - неактуальны все. */
export class ButtonGroup {
  private readonly own = new Set<string>();

  constructor(private readonly entries: Map<string, Entry>) {}

  /** keep - кнопку можно нажимать повторно, запрос она не решает. */
  add(text: string, action: Action, keep = false, prefix = ''): Key {
    const data = prefix + randomBytes(12).toString('base64url');
    const oldest = this.entries.size >= MAX_BUTTONS ? this.entries.keys().next().value : undefined;
    if (oldest !== undefined) this.entries.delete(oldest);
    this.entries.set(data, { action, group: this, keep });
    this.own.add(data);
    return { text, data };
  }

  close(): void {
    for (const data of this.own) this.entries.delete(data);
    this.own.clear();
  }

  get open(): boolean {
    return this.own.size > 0;
  }
}

export const keyboard = (rows: Key[][]): unknown => ({ inline_keyboard: rows.map((row) => row.map((k) => (k.url ? { text: k.text, url: k.url } : { text: k.text, callback_data: k.data }))) });
