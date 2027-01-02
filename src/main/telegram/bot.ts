import type { TelegramState } from '../../shared/telegram.ts';
import { TelegramError, type TelegramPort, type TgCallback, type TgMessage, type TgUpdate, type TgUser } from './api.ts';
import type { BindingCode } from './binding.ts';
import { Buttons } from './buttons.ts';
import { Chat } from './chat.ts';
import type { Boot, BotPorts } from './ports.ts';
import type { Dispatcher } from './general.ts';
import type { Arrival, Seats } from './handover.ts';
import { Room } from './room.ts';
import { backoffMs, Sender } from './sender.ts';
import type { InboxItem, Owner, TelegramConfigStore, TelegramData, TelegramDataStore, Voice } from './store.ts';

const POLL_S = 50;
const POLL_TIMEOUT_MS = (POLL_S + 15) * 1000;
const BUSY_RETRY_MS = 60_000;
/** Telegram не сразу замечает, что прежнее окно Cyborg опрос прекратило. */
const HANDOVER_RETRY_MS = 3000;
const HANDOVER_TRIES = 3;
const TEXT_MAX = 8192;

export const TOPICS_OFF = 'бот не умеет темы: в BotFather включи ему темы в личных чатах (Threaded Mode)';

/** Бот не может работать, пока человек чего-то не изменит; проверка повторяется. */
class Refusal extends Error {}

const dayOf = (ms: number): string => {
  const d = new Date(ms);
  return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
};

export const nameOf = (user: TgUser): string => [user.first_name, user.last_name].filter(Boolean).join(' ') || user.username || String(user.id);

/** Включает темы личного чата; без них у вкладок нет своих веток. */
export async function ensureTopics(api: TelegramPort): Promise<TgUser> {
  const me = await api.call<TgUser>('getMe');
  if (me.has_topics_enabled && !me.allows_users_to_create_topics) return me;
  // Пока темы заводит и человек, клиент Telegram открывает новую на каждое сообщение вне темы.
  await api.call('setMySettings', { has_topics_enabled: true, allows_users_to_create_topics: false }).catch((error) => {
    if (!(error instanceof TelegramError) || error.transient || error.code === 401) throw error;
  });
  const again = await api.call<TgUser>('getMe');
  if (!again.has_topics_enabled) throw new Refusal(TOPICS_OFF);
  return again;
}

export interface BotDeps {
  api: TelegramPort;
  bot: { id: number; username: string };
  config: TelegramConfigStore;
  store: TelegramDataStore;
  ports: BotPorts;
  boot: Boot;
  code: BindingCode;
  dispatcher?: Dispatcher;
  seats: Seats;
  arrival: Arrival;
  onChange(): void;
  /** Токен отозван: бот выключается. */
  onRevoked(): void;
}

/** Опрос Telegram и допуск: всё, что пришло не от привязанного человека, дальше этого класса не идёт. */
export class Bot {
  state: TelegramState = { kind: 'offline', detail: 'подключаюсь' };
  room: Room | null = null;
  private readonly buttons = new Buttons();
  private sender: Sender;
  private readonly data: TelegramData;
  private readonly controller = new AbortController();
  private stopped = false;
  private polled = false;
  private blocked = false;
  private arrival: Arrival | null;

  constructor(private readonly deps: BotDeps) {
    this.arrival = deps.arrival;
    this.data = deps.store.open(deps.bot.id);
    this.sender = this.newSender();
  }

  private newSender(): Sender {
    return new Sender({
      offline: (reason) => this.setState({ kind: 'offline', detail: reason }),
      online: () => this.setState({ kind: 'working' }),
      fatal: (error) => this.fatal(error),
    });
  }

  get droppedToday(): number {
    return this.data.dropped.day === dayOf(Date.now()) ? this.data.dropped.count : 0;
  }

  start(): void {
    this.syncOwner();
    void this.run();
  }

  /** Привязку меняет и окно другого экземпляра. */
  syncOwner(): void {
    const { config } = this.deps.config.read();
    const owner = config.owner;
    if (this.room && owner && this.room.chat.id === owner.chat) return;
    if (this.room) {
      this.room.close();
      // Неотправленное прежнему человеку уже не уходит.
      this.sender.stop();
      this.sender = this.newSender();
    }
    this.room = null;
    if (owner) this.openRoom(owner);
  }

  private openRoom(owner: Owner): Room {
    this.deps.store.claim(owner.chat);
    const { ports, boot, bot, store, dispatcher, seats } = this.deps;
    const settings = () => this.deps.config.read().config.settings;
    this.room = new Room(new Chat(this.deps.api, this.sender, owner.chat), this.data, () => store.save(), this.buttons, ports, boot, settings, bot.username, seats, dispatcher);
    this.room.open(this.arrival);
    this.arrival = null;
    return this.room;
  }

  private setState(state: TelegramState): void {
    if (this.stopped) return;
    const next: TelegramState = this.blocked && state.kind === 'working' ? { kind: 'blocked' } : state;
    if (next.kind === this.state.kind && next.detail === this.state.detail) return;
    this.state = next;
    this.deps.onChange();
  }

  private fatal(error: TelegramError): void {
    if (error.code === 401) return this.deps.onRevoked();
    if (error.code !== 403) return;
    this.blocked = true;
    if (this.room) this.room.notices.muted = true;
    this.setState({ kind: 'blocked' });
  }

  private async run(): Promise<void> {
    let attempt = 0;
    let ready = false;
    let quick = true;
    while (!this.stopped) {
      try {
        if (!ready) {
          const me = await ensureTopics(this.deps.api);
          if (me.id !== this.deps.bot.id) throw new Refusal('токен принадлежит другому боту: замени его в этом окне');
          ready = true;
          void this.sender.send(() => this.deps.api.call('setMyCommands', { commands: [{ command: 'sessions', description: 'Вкладки воркспейса' }, { command: 'workspaces', description: 'Воркспейсы и переход между ними' }, { command: 'help', description: 'Что умеет бот' }] })).catch(() => undefined);
        }
        const updates = await this.deps.api.call<TgUpdate[]>(
          'getUpdates',
          { offset: this.data.offset, timeout: quick ? 0 : POLL_S, allowed_updates: ['message', 'callback_query'] },
          { timeoutMs: POLL_TIMEOUT_MS, signal: this.controller.signal },
        );
        if (this.stopped) return;
        attempt = 0;
        quick = false;
        this.polled = true;
        this.setState({ kind: 'working' });
        if (Array.isArray(updates)) this.take(updates);
      } catch (error) {
        if (this.stopped) return;
        quick = true;
        await this.pause(this.failed(error, attempt++));
      }
    }
  }

  private failed(error: unknown, attempt: number): number {
    if (error instanceof Refusal) {
      this.setState({ kind: 'refused', detail: error.message });
      return BUSY_RETRY_MS;
    }
    if (!(error instanceof TelegramError)) {
      this.setState({ kind: 'offline', detail: (error as Error).message });
      return BUSY_RETRY_MS;
    }
    if (error.code === 401 || error.code === 404) {
      this.deps.onRevoked();
      return BUSY_RETRY_MS;
    }
    if (error.code === 409) {
      this.setState({ kind: 'busy-program' });
      return !this.polled && attempt < HANDOVER_TRIES ? HANDOVER_RETRY_MS : BUSY_RETRY_MS;
    }
    this.setState({ kind: 'offline', detail: error.message });
    return error.retryAfterMs || backoffMs(attempt);
  }

  private pause(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const timer = setTimeout(resolve, ms);
      timer.unref?.();
      this.controller.signal.addEventListener('abort', () => {
        clearTimeout(timer);
        resolve();
      }, { once: true });
    });
  }

  /** Номер обновления и тексты пишутся на диск до разбора: аварийный конец не разберёт их второй раз. */
  private take(updates: TgUpdate[]): void {
    const fresh = updates.filter((u) => Number.isSafeInteger(u?.update_id) && u.update_id >= this.data.offset);
    if (!fresh.length) return;
    this.data.offset = Math.max(...fresh.map((u) => u.update_id)) + 1;
    const steps: (InboxItem | (() => void))[] = [];
    for (const update of fresh) {
      const step = this.admit(update);
      if (!step) continue;
      if (typeof step !== 'function') this.data.inbox.push(step);
      steps.push(step);
    }
    this.deps.store.save();
    let texts: InboxItem[] = [];
    const flush = (): void => {
      if (texts.length) this.room?.texts(texts);
      texts = [];
    };
    for (const step of steps) {
      if (typeof step !== 'function') texts.push(step);
      else {
        flush();
        step();
      }
    }
    flush();
  }

  /** Допуск до разбора содержимого: null - отброшено. */
  private admit({ message, callback_query: callback }: TgUpdate): InboxItem | (() => void) | null {
    const from = callback ? callback.from : message?.from;
    const chat = callback ? callback.message?.chat : message?.chat;
    if (from?.id === this.deps.bot.id) return null;
    const { config } = this.deps.config.read();
    const personal = !!from && !from.is_bot && Number.isSafeInteger(from.id) && chat?.type === 'private';
    if (!config.owner) {
      if (personal && message) this.bind(from, message);
      return null;
    }
    if (!personal || from.id !== config.owner.id || chat?.id !== config.owner.chat) {
      const day = dayOf(Date.now());
      this.data.dropped = { day, count: this.data.dropped.day === day ? this.data.dropped.count + 1 : 1 };
      this.deps.onChange();
      return null;
    }
    this.syncOwner();
    this.unblock();
    if (callback) return () => this.press(callback);
    return message ? this.incoming(message) : null;
  }

  private press(callback: TgCallback): void {
    void this.room?.press(callback);
  }

  private incoming(message: TgMessage): InboxItem | (() => void) | null {
    const thread = message.is_topic_message ? message.message_thread_id : undefined;
    const item = { message: message.message_id, ...(thread !== undefined ? { thread } : {}), date: message.date };
    if (typeof message.text === 'string') return { ...item, text: message.text.slice(0, TEXT_MAX) };
    if (typeof message.voice?.file_id === 'string') return { ...item, text: '', voice: this.voice(message, message.voice) };
    if (isService(message)) return null;
    return () => this.room?.nonText(thread, message.message_id);
  }

  private voice({ caption, from, forward_origin: origin }: TgMessage, { file_id: file, duration, file_size: size }: NonNullable<TgMessage['voice']>): Voice {
    const own = origin?.type === 'user' && origin.sender_user?.id === from?.id;
    return { file, seconds: Number(duration) || 0, ...(size ? { size } : {}), ...(caption ? { caption } : {}), ...(origin && !own ? { forwarded: true } : {}) };
  }

  private bind(from: TgUser, message: TgMessage): void {
    if (typeof message.text !== 'string' || !this.deps.code.try(message.text.slice(0, 100), this.deps.api.now() - message.date * 1000)) return;
    const owner: Owner = { id: from.id, chat: message.chat.id, name: nameOf(from).slice(0, 100) };
    const saved = this.deps.config.update((c) => (c.owner ? c : { ...c, owner }));
    if (saved.owner?.id !== owner.id) return;
    const room = this.openRoom(owner);
    void room.chat.say(undefined, { note: 'Привязано', plain: 'Сюда приходят сообщения о сессиях Cyborg, у каждой вкладки своя тема. /sessions - список вкладок, /help - подсказка.' });
    this.deps.onChange();
  }

  private unblock(): void {
    if (!this.blocked) return;
    this.blocked = false;
    if (this.room) this.room.notices.muted = false;
    this.setState({ kind: 'working' });
  }

  /** Сказанное до этой минуты ушло. */
  async drained(): Promise<void> {
    await this.sender.send(() => Promise.resolve());
  }

  stop(): void {
    if (this.stopped) return;
    this.stopped = true;
    this.room?.close();
    this.sender.stop();
    this.controller.abort();
    this.deps.store.close();
  }
}

const SERVICE = ['forum_topic_created', 'forum_topic_edited', 'forum_topic_closed', 'forum_topic_reopened', 'general_forum_topic_hidden', 'general_forum_topic_unhidden', 'pinned_message', 'message_auto_delete_timer_changed', 'write_access_allowed', 'chat_background_set'];
const isService = (message: TgMessage): boolean => SERVICE.some((key) => key in message);
