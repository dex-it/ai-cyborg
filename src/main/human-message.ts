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
const TAIL_MAX = 256 * 1024;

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

function linesFrom(file: string | undefined, from: number): string[] {
  const start = Math.max(0, from);
  const size = fileSize(file);
  if (!file || size <= start) return [];
  const buffer = Buffer.alloc(size - start);
  try {
    const fd = fs.openSync(file, 'r');
    try {
      fs.readSync(fd, buffer, 0, buffer.length, start);
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return [];
  }
  return buffer.toString('utf8').split('\n');
}

/** Текст, введённый посреди хода, Claude Code ставит в свою очередь: события UserPromptSubmit нет, запись есть в журнале разговора. */
export function queuedInJournal(file: string | undefined, from: number, text: string, within = false): boolean {
  return linesFrom(file, Math.max(from, fileSize(file) - JOURNAL_MAX)).some((line) => {
    if (!line.includes('"queue-operation"') || !line.includes('"enqueue"')) return false;
    try {
      return sameText((JSON.parse(line) as { content?: unknown }).content, text, within);
    } catch {
      return false;
    }
  });
}

/** Ход прерван в терминале (Esc, отказ): события хука об этом нет, последняя запись разговора в журнале - есть. */
export function interruptedInJournal(file: string | undefined, from = 0): boolean {
  for (const line of linesFrom(file, Math.max(from, fileSize(file) - TAIL_MAX)).reverse()) {
    if (!/"type":"(?:user|assistant)"/.test(line)) continue;
    try {
      const entry = JSON.parse(line) as { type?: string; isSidechain?: boolean; message?: { content?: unknown } };
      if (entry.isSidechain || (entry.type !== 'user' && entry.type !== 'assistant')) continue;
      const content = entry.message?.content;
      return entry.type === 'user' && Array.isArray(content) && content.some((part: { text?: unknown }) => typeof part?.text === 'string' && part.text.startsWith('[Request interrupted by user'));
    } catch {
      continue;
    }
  }
  return false;
}
