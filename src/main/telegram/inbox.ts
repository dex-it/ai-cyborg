import { cleanMessage } from '../clean-text.ts';
import type { HumanMessage, HumanState } from '../human-message.ts';
import type { Asks } from './asks.ts';
import type { ButtonGroup, Buttons, Key } from './buttons.ts';
import { StatusLine, type Chat } from './chat.ts';
import type { Dispatcher } from './general.ts';
import type { BotSessions } from './ports.ts';
import type { InboxItem, TelegramData } from './store.ts';
import type { Topics } from './topics.ts';

export const STALE_MS = 2 * 60_000;
const LIST_MAX = 3500;
/** Номер сессии Cyborg: у вкладок номера с единицы. */
const DISPATCHER = 0;
export const NO_DISPATCHER = 'здесь ответить некому: пиши в тему вкладки (список - /sessions) либо включи сессию Cyborg в окне Cyborg';
const MISSED = 'Вопрос уже закрыт. Отправить текст обычным сообщением?';

/** Почему текст нельзя отправить в сессию; null - можно. */
export function textProblem(text: string): string | null {
  const clean = cleanMessage(text);
  if (!clean) return 'в сообщении нет текста';
  if (/^[/!#]/.test(clean)) return 'текст начинается с «/», «!» или «#»: это команда Claude Code, набери её в окне Cyborg';
  return null;
}

interface Delivery {
  item: InboxItem;
  id: number;
  message: HumanMessage;
  status: StatusLine;
  group?: ButtonGroup;
}

/** Тексты человека в темах вкладок и в общей: каждый получает исход, сам дважды в сессию не уходит. */
export class Inbox {
  private readonly active = new Set<Delivery>();
  private stopped = false;

  constructor(
    private readonly chat: Chat,
    private readonly topics: Topics,
    private readonly buttons: Buttons,
    private readonly sessions: BotSessions,
    private readonly data: TelegramData,
    private readonly save: () => void,
    private readonly asks: Pick<Asks, 'take' | 'missed'>,
    /** Кнопка к воркспейсу темы, если отвечает другой. */
    private readonly wayTo: (thread: number | undefined) => Key[][],
    private readonly dispatcher?: Dispatcher,
  ) {}

  /** Куда уходит текст темы; строка - почему некуда. */
  private target(thread: number | undefined): { id: number } | string {
    if (thread === undefined) return this.dispatcher?.enabled ? { id: DISPATCHER } : NO_DISPATCHER;
    const topic = this.topics.byThread(thread);
    return topic ? this.topics.sessionOf(topic) : 'вкладка закрыта';
  }

  /** Тексты одной темы в порядке отправки. */
  take(items: InboxItem[]): void {
    const now = this.chat.api.now();
    const stale = items.filter((item) => now - item.date * 1000 > STALE_MS);
    if (stale.length) this.offer(stale, 'Написано больше двух минут назад, Cyborg был недоступен. Отправить?');
    const missed = items.filter((item) => !stale.includes(item) && this.isMissed(item));
    if (missed.length) this.offer(missed, MISSED);
    for (const item of items) if (!stale.includes(item) && !missed.includes(item)) this.submit(item);
  }

  private isMissed(item: InboxItem): boolean {
    const session = this.target(item.thread);
    return typeof session !== 'string' && session.id !== DISPATCHER && this.asks.missed(session.id, item);
  }

  /** Тексты прошлого запуска без исхода: дошёл ли он до сессии, уже не узнать. */
  restore(): void {
    const left = [...this.data.inbox];
    for (const item of left.filter((i) => i.outcome)) this.finish(item, item.outcome as string, new StatusLine(this.chat, item.thread, item.message));
    const threads = new Map<number | undefined, InboxItem[]>();
    for (const item of left.filter((i) => !i.outcome)) threads.set(item.thread, [...(threads.get(item.thread) ?? []), item]);
    for (const items of threads.values()) this.offer(items, 'Сообщение не дошло: Cyborg закрывался либо бот был выключен или перешёл в другой воркспейс. Отправить?');
  }

  private drop(item: InboxItem): void {
    this.data.inbox = this.data.inbox.filter((i) => i.message !== item.message);
    this.save();
  }

  private finish(item: InboxItem, outcome: string, status: StatusLine, rows: Key[][] = []): void {
    item.outcome = outcome;
    this.save();
    void status.set({ note: outcome }, rows).then(() => this.stopped || this.drop(item));
  }

  /** Решает человек: одним перечнем с общими кнопками. */
  private offer(items: InboxItem[], question: string): void {
    const { thread } = items[0];
    const session = this.target(thread);
    const room = Math.max(40, Math.floor(LIST_MAX / items.length) - 8);
    const list = items.map((item, i) => `${items.length > 1 ? `${i + 1}. ` : ''}${item.text.length > room ? `${item.text.slice(0, room)}…` : item.text}`).join('\n\n').slice(0, LIST_MAX);
    const told = (sent: Promise<unknown>): void => void sent.then(() => this.stopped || items.forEach((item) => this.drop(item)));
    if (typeof session === 'string') return told(this.chat.say(thread, { note: `Не доставлено: ${session}`, plain: list }, { rows: this.wayTo(thread) }));
    const group = this.buttons.group();
    const settle = (note: string) => ({ message }: { message: number }): void => void this.chat.sender.send(() => this.chat.edit(message, { note, plain: list })).catch(() => undefined);
    const send = group.add('Отправить', (press) => {
      settle('Отправляю')(press);
      for (const item of items) this.submit({ ...item, outcome: undefined });
    });
    told(this.chat.say(thread, { note: question, plain: list }, { rows: [[send, group.add('Отбросить', settle('Отброшено'))]] }));
  }

  submit(item: InboxItem, force = false, status = new StatusLine(this.chat, item.thread, item.message)): void {
    if (!this.data.inbox.some((i) => i.message === item.message)) this.data.inbox.push(item);
    else this.data.inbox = this.data.inbox.map((i) => (i.message === item.message ? item : i));
    this.save();
    const session = this.target(item.thread);
    const taken = typeof session === 'string' || session.id === DISPATCHER ? null : this.asks.take(session.id, item);
    if (taken) return this.answering(item, taken, status);
    const problem = typeof session === 'string' ? session : textProblem(item.text);
    if (problem || typeof session === 'string') return this.finish(item, `Не доставлено: ${problem}`, status, typeof session === 'string' ? this.wayTo(item.thread) : []);
    const delivery: Delivery = { item, id: session.id, status, message: { force, onState: (state) => this.onState(delivery, state) } };
    this.active.add(delivery);
    if (session.id === DISPATCHER) this.dispatcher?.sayHuman(item.text, delivery.message, item.message);
    else this.sessions.sayHuman(session.id, item.text, delivery.message);
  }

  private takeBack({ id, message }: Delivery): boolean {
    return id === DISPATCHER ? !!this.dispatcher?.recall(message) : this.sessions.recallHuman(id, message);
  }

  /** Текст ушёл своим ответом на вопрос сессии. */
  private answering(item: InboxItem, taken: Promise<string | null>, status: StatusLine): void {
    item.outcome = 'Не подтверждено, проверь окно';
    this.save();
    void taken.then((outcome) => {
      if (this.stopped) return;
      if (outcome === null) this.offer([item], MISSED);
      else this.finish(item, outcome, status);
    });
  }

  private onState(delivery: Delivery, state: HumanState): void {
    if (!this.active.has(delivery)) return;
    const { item, status } = delivery;
    delivery.group?.close();
    if (state.kind === 'queued') {
      delivery.group = this.buttons.group();
      void status.set({ note: 'В очереди: сессия работает' }, [[delivery.group.add('Отозвать', () => this.recall(delivery))]]);
      return;
    }
    this.active.delete(delivery);
    switch (state.kind) {
      case 'sent':
        // Доставку в общей теме показывает «печатает», а затем ответ.
        if (delivery.id === DISPATCHER && !status.used) return this.drop(item);
        return this.finish(item, 'Отправлено', status);
      case 'unconfirmed':
        return this.finish(item, 'Не подтверждено, проверь окно', status);
      case 'failed':
        return this.finish(item, `Не доставлено: ${state.reason}`, status);
      case 'draft':
        return this.ask(item, 'Не отправлено: в терминале начат ввод', status, 'Отправить всё равно', true);
      case 'ask':
        return this.ask(item, `Не отправлено: ${state.reason}`, status, 'Отправить', false);
    }
  }

  private ask(item: InboxItem, note: string, status: StatusLine, label: string, force: boolean): void {
    const group = this.buttons.group();
    const keys: Key[] = [
      group.add(label, () => this.submit({ ...item, outcome: undefined }, force, status)),
      group.add('Отбросить', () => void status.set({ note: 'Отброшено' })),
    ];
    void status.set({ note }, [keys]).then(() => this.stopped || this.settled(item));
  }

  // Кнопку могли нажать раньше, чем дошёл ответ Telegram: тогда текст снова в работе.
  private settled(item: InboxItem): void {
    if (this.data.inbox.includes(item)) this.drop(item);
  }

  private recall(delivery: Delivery): string | undefined {
    if (!this.active.has(delivery) || !this.takeBack(delivery)) return 'Уже ушло в сессию';
    this.active.delete(delivery);
    this.finish(delivery.item, 'Отозвано', delivery.status);
    return undefined;
  }

  /** Бот выключен: очередь отзывается, у уже вставленного исход неизвестен. */
  stop(): void {
    this.stopped = true;
    for (const delivery of this.active) {
      if (!this.takeBack(delivery)) delivery.item.outcome = 'Не подтверждено, проверь окно';
    }
    this.active.clear();
    this.save();
  }
}
