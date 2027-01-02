import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { TestContext } from 'node:test';
import { AskDesk, type Held } from '../src/main/asks';
import type { HumanMessage, HumanState } from '../src/main/human-message';
import type { SessionEvent, SessionInfo } from '../src/main/sessions';
import { TelegramError, type TelegramPort, type TgMessage, type TgUpdate } from '../src/main/telegram/api';
import type { Dispatcher } from '../src/main/telegram/general';
import type { WorkspacePort } from '../src/main/telegram/handover';
import type { BotPorts } from '../src/main/telegram/ports';
import { TelegramService } from '../src/main/telegram/service';
import type { SpeechView } from '../src/shared/telegram';
import { until } from './helpers';

export const OWNER = { id: 7001, is_bot: false, first_name: 'Аня', username: 'anya' };
export const STRANGER = { id: 7002, is_bot: false, first_name: 'Аня', username: 'anya' };
export const TOKEN = '123456789:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';

interface Sent {
  id: number;
  thread?: number;
  text: string;
  html: boolean;
  rows: { text: string; callback_data?: string; url?: string }[][];
}

/** Bot API в памяти: темы, сообщения и очередь обновлений. */
export class FakeTelegram {
  me = { id: 500, is_bot: true, first_name: 'Cyborg', username: 'my_cyborg_bot', has_topics_enabled: false, allows_users_to_create_topics: false };
  calls: { method: string; params: any }[] = [];
  topics = new Map<number, string>();
  messages = new Map<number, Sent>();
  files: { thread?: number; name: string; content: string }[] = [];
  answers: (string | undefined)[] = [];
  clock = () => Date.now();
  /** Ответ на вызов вместо обычного: бросает либо возвращает undefined. */
  intercept: (method: string, params: any) => void = () => undefined;
  private updates: TgUpdate[] = [];
  private nextUpdate = 100;
  private nextId = 1000;
  private waiters: (() => void)[] = [];

  port(): TelegramPort {
    return {
      call: (method, params = {}, options = {}) => this.call(method, params, options.signal) as Promise<any>,
      sendFile: async (_chat, thread, name, content) => {
        this.intercept('sendDocument', { message_thread_id: thread });
        this.files.push({ thread, name, content });
        return { message_id: this.nextId++ } as TgMessage;
      },
      download: async (file) => {
        this.intercept('getFile', { file_id: file });
        return new TextEncoder().encode(file);
      },
      now: () => this.clock(),
    };
  }

  private async call(method: string, params: any, signal?: AbortSignal): Promise<unknown> {
    await Promise.resolve();
    if (method !== 'getUpdates') this.calls.push({ method, params });
    this.intercept(method, params);
    if (params.message_thread_id !== undefined && !this.topics.has(params.message_thread_id)) throw new TelegramError(400, 'Bad Request: message thread not found');
    switch (method) {
      case 'getMe':
        return { ...this.me };
      case 'setMySettings':
        Object.assign(this.me, params);
        return true;
      case 'getUpdates':
        return this.poll(params, signal);
      case 'createForumTopic': {
        const thread = this.nextId++;
        this.topics.set(thread, params.name);
        return { message_thread_id: thread, name: params.name };
      }
      case 'editForumTopic':
        this.topics.set(params.message_thread_id, params.name);
        return true;
      case 'deleteForumTopic':
        this.topics.delete(params.message_thread_id);
        return true;
      case 'sendMessage': {
        const id = this.nextId++;
        this.messages.set(id, { id, thread: params.message_thread_id, text: params.text, html: params.parse_mode === 'HTML', rows: params.reply_markup?.inline_keyboard ?? [] });
        return { message_id: id };
      }
      case 'editMessageText':
      case 'editMessageReplyMarkup': {
        const message = this.messages.get(params.message_id);
        if (!message) throw new TelegramError(400, 'Bad Request: message to edit not found');
        if (params.text !== undefined) message.text = params.text;
        message.rows = params.reply_markup?.inline_keyboard ?? [];
        return true;
      }
      case 'answerCallbackQuery':
        this.answers.push(params.text);
        return true;
      default:
        return true;
    }
  }

  private async poll({ offset, timeout }: { offset: number; timeout: number }, signal?: AbortSignal): Promise<TgUpdate[]> {
    this.updates = this.updates.filter((u) => u.update_id >= offset);
    if (this.updates.length || !timeout) return this.updates;
    await new Promise<void>((resolve) => {
      this.waiters.push(resolve);
      signal?.addEventListener('abort', () => resolve(), { once: true });
    });
    if (signal?.aborted) throw new TelegramError(0, 'запрос отменён');
    return this.updates.filter((u) => u.update_id >= offset);
  }

  push(...updates: Omit<TgUpdate, 'update_id'>[]): void {
    for (const update of updates) this.updates.push({ update_id: this.nextUpdate++, ...update });
    for (const wake of this.waiters.splice(0)) wake();
  }

  /** Сообщение человека; ageS - сколько секунд назад написано. */
  message(text: string | undefined, options: { thread?: number; from?: typeof OWNER; chat?: { id: number; type: string }; ageS?: number } = {}): Omit<TgUpdate, 'update_id'> {
    const from = options.from ?? OWNER;
    return {
      message: {
        message_id: this.nextId++,
        date: Math.floor(this.clock() / 1000) - (options.ageS ?? 0),
        from,
        chat: options.chat ?? { id: from.id, type: 'private' },
        ...(options.thread !== undefined ? { message_thread_id: options.thread, is_topic_message: true } : {}),
        ...(text !== undefined ? { text } : {}),
      },
    };
  }

  /** Голосовое; file - имя файла, по нему подставное распознавание отдаёт текст. */
  voice(file: string, { duration = 9, extra = {}, ...options }: { duration?: number; extra?: Partial<TgMessage> } & Parameters<FakeTelegram['message']>[1] = {}): Omit<TgUpdate, 'update_id'> {
    const update = this.message(undefined, options);
    Object.assign(update.message as TgMessage, { voice: { file_id: file, duration }, ...extra });
    return update;
  }

  press(label: string, from = OWNER): void {
    const found = [...this.messages.values()].reverse().find((m) => m.rows.flat().some((k) => k.text === label));
    const key = found?.rows.flat().find((k) => k.text === label);
    if (!found || !key) throw new Error(`кнопки «${label}» нет`);
    this.pressData(key.callback_data ?? '', found, from);
  }

  pressData(data: string, message: Sent, from = OWNER): void {
    this.push({ callback_query: { id: `c${this.nextUpdate}`, from, data, message: { message_id: message.id, date: 0, chat: { id: from.id, type: 'private' }, ...(message.thread !== undefined ? { message_thread_id: message.thread } : {}) } } });
  }

  texts(thread?: number): string[] {
    return [...this.messages.values()].filter((m) => m.thread === thread).map((m) => m.text);
  }

  all(): string {
    return [...this.messages.values()].map((m) => m.text).join('\n---\n');
  }

  threadOf(part: string): number {
    for (const [thread, name] of this.topics) if (name.includes(part)) return thread;
    throw new Error(`темы «${part}» нет`);
  }

  labels(): string[] {
    return [...this.messages.values()].flatMap((m) => m.rows.flat().map((k) => k.text));
  }
}

export class FakeSessions {
  list = new Map<number, SessionInfo>();
  said: { id: number; text: string; message: HumanMessage }[] = [];
  /** Исход сразу при отправке; null - решает тест. */
  reply: HumanState | null = { kind: 'sent' };
  recalled = true;

  add(id: number, extra: Partial<SessionInfo> = {}): SessionInfo {
    const info: SessionInfo = { id, project: 'p', dirs: ['/repo/api'], cwd: '/repo/api', state: 'waiting', queued: 0, ...extra };
    this.list.set(id, info);
    return info;
  }
  set(id: number, extra: Partial<SessionInfo>): void {
    this.list.set(id, { ...(this.list.get(id) as SessionInfo), ...extra });
  }
  info = (id: number): SessionInfo | null => this.list.get(id) ?? null;
  all = (): SessionInfo[] => [...this.list.values()];
  sayHuman = (id: number, text: string, message: HumanMessage): void => {
    this.said.push({ id, text, message });
    if (this.reply) message.onState(this.reply);
  };
  recallHuman = (): boolean => this.recalled;
}

/** Распознавание под управлением теста: без hold текст - имя файла. */
export class FakeSpeech {
  trouble: string | null = null;
  hold = false;
  started: string[] = [];
  aborted = 0;
  private waiting: { resolve(text: string): void; reject(error: Error): void }[] = [];
  problem = (): string | null => this.trouble;
  view = (): SpeechView => ({ state: this.trouble ? 'absent' : 'ready', bytes: 0 });
  hear = (audio: Uint8Array, signal: AbortSignal): Promise<string> => {
    const name = new TextDecoder().decode(audio);
    this.started.push(name);
    if (!this.hold) return Promise.resolve(name);
    return new Promise((resolve, reject) => {
      this.waiting.push({ resolve, reject });
      signal.addEventListener('abort', () => (this.aborted++, reject(new Error('отменено'))), { once: true });
    });
  };
  heard(text: string): void {
    this.waiting.shift()?.resolve(text);
  }
  failed(reason: string): void {
    this.waiting.shift()?.reject(new Error(reason));
  }
}

export const crypt = (available = true) => ({
  available: () => available,
  encrypt: (text: string) => Buffer.from(Buffer.from(text).map((b) => b ^ 0x5a)),
  decrypt: (data: Buffer) => Buffer.from(data.map((b) => b ^ 0x5a)).toString(),
});

export interface Rig {
  tg: FakeTelegram;
  sessions: FakeSessions;
  service: TelegramService;
  speech: FakeSpeech;
  asks: AskDesk;
  /** Ожидающий хук: отдаёт запрос, принимает решение; abort - диалог закрыт в терминале. */
  hook(id: number, body: object): FakeHook;
  userData: string;
  ports: BotPorts & { awayNow: boolean | null };
  changes: () => number;
  event(channel: string, payload: unknown): void;
  /** Закрыть и запустить заново: тот же каталог данных. */
  restart(pid?: number): void;
  /** Ещё один экземпляр на том же каталоге. */
  second(pid: number, workspace?: string, sessions?: FakeSessions): TelegramService;
  /** Какие воркспейсы есть на компьютере; открыт тот, чей экземпляр жив. */
  workspaces: WorkspacePort & { opened: Set<string> };
  settle(): Promise<void>;
}

export interface FakeHook {
  body: any;
  output?: any;
  done: boolean;
  abort(): void;
}

export const settle = async (turns = 60): Promise<void> => {
  for (let i = 0; i < turns; i++) await new Promise((resolve) => setImmediate(resolve));
};

export function telegramRig(t: TestContext, options: { available?: boolean; away?: boolean | null; dispatcher?: Dispatcher } = {}): Rig {
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'cyborg-tg-'));
  const tg = new FakeTelegram();
  const sessions = new FakeSessions();
  const speech = new FakeSpeech();
  const ports = {
    sessions,
    speech,
    projectName: () => 'ai-cyborg',
    remoteSid: (id: number) => (sessions.info(id)?.host ? `sid${id}` : null),
    awayNow: options.away === undefined ? true : options.away,
    away: (): boolean | null => ports.awayNow,
    isAlive: (pid: number) => alive.has(pid),
    bootedAt: (): number => 0,
    askGraceMs: 0,
  };
  const desk = (): AskDesk => new AskDesk({ sync: () => undefined, answered: (id) => sessions.set(id, { state: 'working' }), confirmMs: 20 });
  const alive = new Set<number>();
  let changes = 0;
  const open: TelegramService[] = [];
  const opened = new Set<string>();
  const workspaces = {
    opened,
    recent: (): string[] => [],
    exists: (): boolean => true,
    isOpen: (file: string): boolean => opened.has(file),
    open: (): Promise<string | null> => Promise.resolve('не настроено'),
  };
  const make = (pid: number, workspace: string, asks = desk(), own = sessions): TelegramService => {
    alive.add(pid);
    opened.add(workspace);
    const service = new TelegramService({
      userData,
      crypt: crypt(options.available !== false),
      fetch: () => Promise.reject(new Error('сети в тестах нет')),
      ports: Object.assign(Object.create(ports) as typeof ports, { asks, sessions: own }),
      workspace: () => ({ file: workspace, name: path.basename(workspace, '.cyws') }),
      workspaces,
      onChange: () => void changes++,
      dispatcher: options.dispatcher,
      speech,
      api: () => tg.port(),
      pid,
    });
    open.push(service);
    const close = service.close.bind(service);
    service.close = () => {
      close();
      alive.delete(pid);
      opened.delete(workspace);
    };
    return service;
  };
  const first = desk();
  const rig: Rig = {
    tg,
    sessions,
    speech,
    userData,
    ports: Object.assign(ports, { asks: first }),
    asks: first,
    hook: (id, body) => {
      const controller = new AbortController();
      const hook: FakeHook = { body: { tool_input: {}, cwd: '/repo/api', ...body }, done: false, abort: () => controller.abort() };
      void rig.asks.hold(id, hook.body, controller.signal).then((held: Held | null) => {
        hook.done = true;
        hook.output = held?.output;
        held?.delivered(!controller.signal.aborted);
        const questions = hook.body.tool_name === 'AskUserQuestion' && held;
        if (questions) rig.asks.event(id, { ...hook.body, hook_event_name: 'PostToolUse' } as SessionEvent);
      });
      return hook;
    },
    service: make(1, '/w/main.cyws', first),
    changes: () => changes,
    event: (channel, payload) => rig.service.sessionEvent(channel, payload),
    restart: (pid = 2) => {
      rig.service.close();
      rig.asks = desk();
      rig.service = make(pid, '/w/main.cyws', rig.asks);
      rig.service.start();
    },
    second: (pid, workspace = '/w/other.cyws', own) => make(pid, workspace, desk(), own),
    workspaces,
    settle,
  };
  t.after(() => {
    for (const service of open) service.close();
    fs.rmSync(userData, { recursive: true, force: true });
  });
  return rig;
}

/** Бот подключён и привязан к OWNER. */
export async function bound(t: TestContext, options: Parameters<typeof telegramRig>[1] = {}): Promise<Rig> {
  const rig = telegramRig(t, options);
  rig.service.start();
  await rig.service.setToken(TOKEN);
  await settle();
  const code = rig.service.view().code?.value ?? '';
  rig.tg.push(rig.tg.message(code));
  await settle();
  if (!rig.service.view().owner) throw new Error('привязка не состоялась');
  rig.tg.messages.clear();
  rig.tg.calls.length = 0;
  return rig;
}

export { until };
