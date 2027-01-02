import fs from 'node:fs';
import path from 'node:path';
import { TELEGRAM_DEFAULTS, type TelegramSettings } from '../../shared/telegram.ts';
import { keepCorruptCopy, writeJsonAtomic } from '../jsonfile.ts';

export interface Owner {
  id: number;
  chat: number;
  name: string;
}

/** Настройки, общие для экземпляров: меняет окно любого из них. */
export interface TelegramConfig {
  bot: { id: number; name: string; username: string } | null;
  owner: Owner | null;
  /** Файлы воркспейсов, где бот включён. */
  enabled: string[];
  settings: TelegramSettings;
  /** Меняется с каждым новым токеном: держащий бота экземпляр перечитывает его. */
  tokenRev: string;
}

const EMPTY: TelegramConfig = { bot: null, owner: null, enabled: [], settings: TELEGRAM_DEFAULTS, tokenRev: '' };

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isId = (v: unknown): v is number => Number.isSafeInteger(v) && v !== 0;

export function parseSettings(value: unknown): TelegramSettings {
  const { content, when } = isObject(value) ? value : {};
  return { content: content === 'reason' ? 'reason' : 'tail', when: when === 'always' ? 'always' : 'away' };
}

function parseConfig(value: unknown): TelegramConfig | null {
  if (!isObject(value) || value.version !== 1) return null;
  const { bot, owner, enabled, settings, tokenRev } = value;
  const validBot = isObject(bot) && isId(bot.id) && typeof bot.name === 'string' && typeof bot.username === 'string';
  const validOwner = isObject(owner) && isId(owner.id) && isId(owner.chat) && typeof owner.name === 'string';
  if ((bot !== null && !validBot) || (owner !== null && !validOwner) || !Array.isArray(enabled)) return null;
  return {
    bot: validBot ? { id: bot.id as number, name: bot.name as string, username: bot.username as string } : null,
    owner: validOwner ? { id: owner.id as number, chat: owner.chat as number, name: owner.name as string } : null,
    enabled: enabled.filter((f): f is string => typeof f === 'string'),
    settings: parseSettings(settings),
    tokenRev: typeof tokenRev === 'string' ? tokenRev : '',
  };
}

export class TelegramConfigStore {
  constructor(private readonly file: string) {}

  /** problem - файл есть, но не читается: привязки нет, и бот не исполняет ничего. */
  read(): { config: TelegramConfig; problem: string | null } {
    let raw: string;
    try {
      raw = fs.readFileSync(this.file, 'utf8');
    } catch (error) {
      return { config: EMPTY, problem: (error as NodeJS.ErrnoException).code === 'ENOENT' ? null : 'файл настроек бота не читается' };
    }
    try {
      const config = parseConfig(JSON.parse(raw));
      if (config) return { config, problem: null };
    } catch {
      // Не JSON: причина ниже.
    }
    return { config: EMPTY, problem: 'файл настроек бота повреждён: подключи бота заново' };
  }

  /** Перечитывает файл перед записью: другое окно могло изменить соседнюю настройку. */
  update(change: (config: TelegramConfig) => TelegramConfig): TelegramConfig {
    const { config, problem } = this.read();
    if (problem) {
      try {
        keepCorruptCopy(this.file, fs.readFileSync(this.file), new Date(), 0o600);
      } catch {
        // Нечитаемый файл скопировать нельзя.
      }
    }
    const next = change(config);
    writeJsonAtomic(this.file, { version: 1, ...next }, 0o600);
    return next;
  }
}

export interface Topic {
  thread: number;
  /** Сессия: remote:<хост>:<sid> либо local:<запуск>:<номер>. */
  key: string;
  title: string;
  /** Процесс Cyborg, где живёт локальная сессия, и когда заведена тема: после перезагрузки номер процесса достаётся другой программе. */
  pid?: number;
  at?: number;
  closed?: boolean;
  /** Воркспейс вкладки; paused - бот сейчас у другого, и название темы с отметкой. */
  workspace?: string;
  paused?: boolean;
  /** Отпечаток состояния вкладки при последнем сообщении в теме. */
  shown?: string;
}

export interface Voice {
  /** Идентификатор файла в Telegram. */
  file: string;
  seconds: number;
  size?: number;
  caption?: string;
  /** Переслано: сказать мог не привязанный человек. */
  forwarded?: boolean;
}

/** Текст человека, принятый от Telegram и ещё не получивший исхода. */
export interface InboxItem {
  message: number;
  thread?: number;
  date: number;
  /** У голосового пуст, пока оно не распознано. */
  text: string;
  voice?: Voice;
  /** Исход известен, но человеку ещё не сказан. */
  outcome?: string;
}

export interface TelegramData {
  botId: number;
  /** Чат, которому принадлежат темы и тексты. */
  chat: number;
  offset: number;
  topics: Topic[];
  inbox: InboxItem[];
  dropped: { day: string; count: number };
  /** Темы, созданные не ботом: о них уже сказано. */
  foreign: number[];
  /** Сообщения с кнопками ответа сессиям: после аварийного конца кнопки с них снимаются. */
  asks: number[];
  /** Воркспейс, который отвечал последним. */
  workspace?: string;
}

const emptyData = (botId: number): TelegramData => ({ botId, chat: 0, offset: 0, topics: [], inbox: [], dropped: { day: '', count: 0 }, foreign: [], asks: [] });

const isTopic = (v: unknown): v is Topic => isObject(v) && isId(v.thread) && typeof v.key === 'string' && typeof v.title === 'string';
const isVoice = (v: unknown): v is Voice => isObject(v) && typeof v.file === 'string' && typeof v.seconds === 'number';
const isInbox = (v: unknown): v is InboxItem => isObject(v) && isId(v.message) && typeof v.text === 'string' && typeof v.date === 'number' && (v.voice === undefined || isVoice(v.voice));

/** Состояние ведёт только экземпляр, который держит бота. */
export class TelegramDataStore {
  private data: TelegramData | null = null;

  constructor(private readonly file: string) {}

  open(botId: number): TelegramData {
    let parsed: unknown = null;
    try {
      parsed = JSON.parse(fs.readFileSync(this.file, 'utf8'));
    } catch {
      // Нет файла либо он повреждён: темы создаются заново.
    }
    const data = emptyData(botId);
    if (isObject(parsed) && parsed.botId === botId) {
      data.offset = Number.isSafeInteger(parsed.offset) ? (parsed.offset as number) : 0;
      if (isId(parsed.chat)) data.chat = parsed.chat;
      if (Array.isArray(parsed.topics)) data.topics = parsed.topics.filter(isTopic);
      if (Array.isArray(parsed.inbox)) data.inbox = parsed.inbox.filter(isInbox);
      if (Array.isArray(parsed.foreign)) data.foreign = parsed.foreign.filter(isId);
      if (Array.isArray(parsed.asks)) data.asks = parsed.asks.filter(isId);
      if (typeof parsed.workspace === 'string') data.workspace = parsed.workspace;
      if (isObject(parsed.dropped) && typeof parsed.dropped.day === 'string' && Number.isSafeInteger(parsed.dropped.count)) data.dropped = parsed.dropped as TelegramData['dropped'];
    }
    this.data = data;
    return data;
  }

  /** Темы и тексты прежнего человека новому не достаются. */
  claim(chat: number): void {
    if (!this.data || this.data.chat === chat) return;
    Object.assign(this.data, { chat, topics: [], inbox: [], foreign: [], asks: [], workspace: undefined });
    this.save();
  }

  save(): void {
    if (this.data) writeJsonAtomic(this.file, this.data, 0o600);
  }

  erase(): void {
    this.data = null;
    fs.rmSync(this.file, { force: true });
  }

  close(): void {
    this.data = null;
  }
}

export const configFileOf = (userData: string): string => path.join(userData, 'telegram.json');
export const dataFileOf = (userData: string): string => path.join(userData, 'telegram-state.json');
export const tokenFileOf = (userData: string): string => path.join(userData, 'telegram-token.bin');
export const handoverFileOf = (userData: string): string => path.join(userData, 'telegram-handover.json');
export const lockBaseOf = (userData: string): string => path.join(userData, 'telegram-bot');
