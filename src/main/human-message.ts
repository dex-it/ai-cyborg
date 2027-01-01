import fs from 'node:fs';

/** Исход текста человека, пришедшего не из окна: queued - промежуточный, остальные окончательные. */
export type HumanState =
  | { kind: 'queued' }
  | { kind: 'sent' }
  /** Enter отправлен, но сессия не подтвердила приём. */
  | { kind: 'unconfirmed' }
  | { kind: 'failed'; reason: string }
  /** В терминале начат ввод: текст склеился бы с ним. */
  | { kind: 'draft' }
  /** Обстановка сменилась, пока текст ждал: отправлять ли его, решает человек. */
  | { kind: 'ask'; reason: string };

export interface HumanMessage {
  onState(state: HumanState): void;
  /** Отправить, хотя в терминале начат ввод. */
  force?: boolean;
  timer?: NodeJS.Timeout;
}

/** Сообщение очереди сессии: от другой сессии либо (human) от самого человека. */
export interface Outgoing {
  text: string;
  human?: HumanMessage;
}

export const HUMAN_QUEUE_TTL_MS = 30 * 60_000;
export const ACCEPT_TIMEOUT_MS = 10_000;
export const ACCEPT_POLL_MS = 500;
const JOURNAL_MAX = 4 * 1024 * 1024;

const flat = (text: string): string => text.replace(/\s+/g, ' ').trim();

/** within - текст дописан к черновику терминала и приходит вместе с ним. */
export function sameText(a: unknown, b: string, within = false): boolean {
  if (typeof a !== 'string') return false;
  return within ? flat(a).includes(flat(b)) : flat(a) === flat(b);
}

export const fileSize = (file: string | undefined): number => {
  try {
    return file ? fs.statSync(file).size : 0;
  } catch {
    return 0;
  }
};

/** Текст, введённый посреди хода, Claude Code ставит в свою очередь: события UserPromptSubmit нет, запись есть в журнале разговора. */
export function queuedInJournal(file: string | undefined, from: number, text: string, within = false): boolean {
  const size = fileSize(file);
  if (!file || size <= from) return false;
  const start = Math.max(from, size - JOURNAL_MAX);
  const buffer = Buffer.alloc(size - start);
  try {
    const fd = fs.openSync(file, 'r');
    try {
      fs.readSync(fd, buffer, 0, buffer.length, start);
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return false;
  }
  return buffer
    .toString('utf8')
    .split('\n')
    .some((line) => {
      if (!line.includes('"queue-operation"') || !line.includes('"enqueue"')) return false;
      try {
        return sameText((JSON.parse(line) as { content?: unknown }).content, text, within);
      } catch {
        return false;
      }
    });
}
