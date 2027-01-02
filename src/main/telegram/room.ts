import type { TelegramSettings } from '../../shared/telegram.ts';
import type { SessionInfo } from '../sessions.ts';
import type { TgCallback } from './api.ts';
import { Asks } from './asks.ts';
import { FULL_PREFIX, type Buttons, type Key } from './buttons.ts';
import type { Chat } from './chat.ts';
import { GeneralTopic, type Dispatcher } from './general.ts';
import { Inbox } from './inbox.ts';
import { Notices, type ExitEvent } from './notices.ts';
import type { Arrival, Seat, Seats } from './handover.ts';
import type { Boot, BotPorts } from './ports.ts';
import type { InboxItem, TelegramData } from './store.ts';
import { workspaceDisplayName } from '../workspaces.ts';
import { DELETE_PREFIX, Topics } from './topics.ts';

const LIST_CHUNK = 30;
const COMMANDS = new Set(['sessions', 'workspaces', 'help', 'start']);

const HELP = [
  'Тема - вкладка Cyborg: бот пишет туда, когда сессия закончила ход или ждёт, а твой текст уходит в эту сессию.',
  'Голосовое - то же, что текст: компьютер с Cyborg распознаёт его и показывает, что услышал.',
  'Вопрос и разрешение решаются кнопками под сообщением либо в окне Cyborg - как раньше успеешь.',
  'Текст здесь, в общей теме, уходит сессии Cyborg, если она включена: она управляет вкладками по твоей просьбе.',
  '/sessions - все вкладки воркспейса с переходом в их темы.',
  '/workspaces - воркспейсы, где бот включён, и переход к нужному кнопкой: темы перестроятся под его вкладки.',
  '/help - эта подсказка.',
].join('\n\n');

const STATES: Record<SessionInfo['state'], string> = { starting: 'запускается', working: 'работает', waiting: 'ждёт ответа', asking: 'ждёт человека', exited: 'завершилась' };
const stateOf = (info: SessionInfo): string => [info.state === 'asking' && info.reason ? info.reason.toLowerCase() : STATES[info.state], info.link === 'offline' ? 'нет связи с хостом' : ''].filter(Boolean).join(', ');

const seatState = ({ here, open }: Seat, tabs: number): string => (here ? `отвечает сейчас, вкладок: ${tabs}` : open ? 'открыт' : 'закрыт, откроется на компьютере');

const aboutOf = (info: SessionInfo): string => `Вкладка ${stateOf(info)}${info.state === 'asking' ? ': ответь в окне Cyborg' : ''}`;

/** Разговор с привязанным человеком: темы вкладок, сообщения о них и общая тема. */
export class Room {
  readonly topics: Topics;
  readonly notices: Notices;
  readonly inbox: Inbox;
  readonly asks: Asks;
  readonly general: GeneralTopic;

  constructor(
    readonly chat: Chat,
    private readonly data: TelegramData,
    private readonly save: () => void,
    readonly buttons: Buttons,
    private readonly ports: BotPorts,
    boot: Boot,
    settings: () => TelegramSettings,
    private readonly botName: string,
    private readonly seats: Seats,
    dispatcher?: Dispatcher,
  ) {
    const reasonOnly = (): boolean => settings().content === 'reason';
    this.topics = new Topics(chat, data, save, ports, boot, seats.here.file);
    this.notices = new Notices(chat, this.topics, buttons, ports, settings, ports.askGraceMs);
    this.asks = new Asks(chat, this.topics, this.notices, buttons, ports, data, save, reasonOnly);
    this.inbox = new Inbox(chat, this.topics, buttons, ports.sessions, data, save, this.asks, (thread) => this.wayTo(thread), ports.speech, dispatcher);
    this.general = new GeneralTopic(chat, buttons, reasonOnly);
  }

  open(arrival: Arrival | null): void {
    this.asks.start();
    this.arrive(arrival);
    this.inbox.restore();
    this.topics.closeOrphans();
  }

  /** Бот перешёл от другого воркспейса: человек узнаёт, кто теперь отвечает. */
  private arrive(arrival: Arrival | null): void {
    const { here } = this.seats;
    const before = this.data.workspace;
    this.data.workspace = here.file;
    this.save();
    if (before !== undefined && before !== here.file) {
      this.topics.pauseOthers();
      const why = arrival?.asked ? 'Темы перестраиваются под его вкладки' : `Окно воркспейса «${workspaceDisplayName(before)}» закрыто либо бот в нём выключен`;
      void this.chat.say(undefined, { note: `Теперь отвечает воркспейс «${here.name}»`, plain: why }, { silent: !arrival?.asked && this.ports.away() === false });
      if (arrival?.asked) void this.rebuild();
    } else if (arrival?.refused) void this.chat.say(undefined, { note: `«${arrival.refused}» бота не взял: снова отвечает «${here.name}»` });
  }

  /** Темы всех вкладок этого воркспейса и список с переходами. */
  private async rebuild(): Promise<void> {
    const live = this.ports.sessions.all().filter((info) => info.state !== 'exited');
    await Promise.all(live.map((info) => (this.topics.isShown(info) ? this.topics.open(info).catch(() => undefined) : this.notices.snapshot(info.id, aboutOf))));
    this.list(undefined, this.cleanup());
  }

  private seatKey(seat: Seat): Key {
    return this.buttons.group().add(`${seat.open ? 'Перейти' : 'Открыть'}: ${seat.name}`, () => this.seats.go(seat.file), true);
  }

  /** Переход к воркспейсу, чья вкладка в этой теме. */
  private wayTo(thread: number | undefined): Key[][] {
    const file = thread === undefined ? undefined : this.topics.byThread(thread)?.workspace;
    const seat = file && this.seats.list().seats.find((s) => s.file === file && !s.here);
    return seat ? [[this.seatKey(seat)]] : [];
  }

  private menu(...names: ('sessions' | 'workspaces')[]): Key[] {
    const group = this.buttons.group();
    return names.map((name) => (name === 'sessions' ? group.add('Вкладки', ({ thread }) => this.list(thread), true) : group.add('Воркспейсы', ({ thread }) => this.workspaces(thread), true)));
  }

  /** Кнопка удаления тем других воркспейсов; нечего удалять - пусто. */
  private cleanup(): Key[][] {
    const count = this.topics.paused.length;
    if (!count) return [];
    const remove = ({ message }: { message: number }): string => {
      this.chat.dropButtons(message);
      void this.topics.removePaused().then(
        (removed) => this.chat.say(undefined, { note: `Удалено тем других воркспейсов: ${removed}` }, { silent: true }),
        (error) => this.chat.say(undefined, { note: `Темы удалены не все: ${(error as Error).message}` }),
      );
      return 'Удаляю';
    };
    return [[this.buttons.group().add(`Удалить темы других воркспейсов: ${count}`, remove)]];
  }

  sessionEvent(channel: string, payload: unknown): void {
    const { id, event, reason, text, full } = payload as { id: number; event?: string; reason?: string; text?: string; full?: string };
    if (channel === 'session:activity') this.notices.activity(id, event);
    else if (channel === 'session:waiting') this.notices.waiting(id, reason ?? '');
    else if (channel === 'session:stalled') this.notices.stalled(id);
    else if (channel === 'session:report') this.notices.report(id, text ?? '', full ?? '');
    else if (channel === 'session:exit') this.notices.exit(payload as ExitEvent);
    else if (channel === 'session:task' || channel === 'session:cwd') this.topics.rename(id);
  }

  /** Сообщения привязанного человека в порядке прихода. */
  texts(items: InboxItem[]): void {
    const threads = new Map<number | undefined, InboxItem[]>();
    for (const item of items) threads.set(item.thread, [...(threads.get(item.thread) ?? []), item]);
    for (const [thread, all] of threads) {
      const list = all.filter((item) => !this.command(item));
      if (!list.length) continue;
      if (thread === undefined) this.inbox.take(list);
      else if (this.topics.byThread(thread)) this.inbox.take(list);
      else this.foreign(thread, list);
    }
  }

  nonText(thread: number | undefined, message: number): void {
    if (thread !== undefined && !this.topics.byThread(thread)) return this.foreign(thread, []);
    void this.chat.say(thread, { note: 'Не доставлено: бот понимает только текст и голосовые' }, { replyTo: message, silent: true });
  }

  private settle(items: InboxItem[]): void {
    this.data.inbox = this.data.inbox.filter((i) => !items.some((item) => item.message === i.message));
    this.save();
  }

  private foreign(thread: number, items: InboxItem[]): void {
    this.settle(items);
    if (this.data.foreign.includes(thread)) return;
    this.data.foreign.push(thread);
    this.save();
    void this.chat.say(thread, { note: 'Эту тему создал не Cyborg, сообщения из неё никуда не уходят. Вкладки - /sessions в общей теме' });
  }

  /** true - это команда бота, она исполнена. */
  private command(item: InboxItem): boolean {
    const command = /^\/(\w+)(?:@(\w+))?(?:\s|$)/.exec(item.text.trim());
    const name = command && (!command[2] || command[2].toLowerCase() === this.botName.toLowerCase()) ? command[1].toLowerCase() : '';
    const { thread } = item;
    // В теме вкладки остальное с «/» - команда Claude Code, её судит отправка.
    if (!name || (thread !== undefined && !COMMANDS.has(name))) return false;
    this.settle([item]);
    if (name === 'sessions') this.list(thread);
    else if (name === 'workspaces') this.workspaces(thread);
    else if (name === 'help' || name === 'start') void this.chat.say(thread, { plain: HELP }, { rows: [this.menu('sessions', 'workspaces')] });
    else void this.chat.say(undefined, { note: 'Такой команды нет', plain: HELP }, { replyTo: item.message });
    return true;
  }

  private workspaces(thread?: number): void {
    const { seats, silent } = this.seats.list();
    const tabs = this.ports.sessions.all().length;
    const others = seats.filter((seat) => !seat.here);
    const hints = [
      silent ? `Открыты ещё и без бота: ${silent}` : '',
      silent || !others.length ? 'Кнопка перехода появится, когда бот включён в окне нужного воркспейса: Воркспейс → Telegram…' : '',
    ].filter(Boolean);
    const plain = [seats.map((seat) => `${seat.here ? '●' : '○'} ${seat.name} - ${seatState(seat, tabs)}`).join('\n'), hints.join('\n')].filter(Boolean).join('\n\n');
    void this.chat.say(thread, { note: 'Воркспейсы', plain }, { rows: [...others.map((seat) => [this.seatKey(seat)]), ...this.cleanup(), this.menu('sessions')] });
  }

  private list(thread?: number, extra: Key[][] = []): void {
    const all = this.ports.sessions.all();
    const last = [...extra, this.menu('workspaces')];
    if (!all.length) return void this.chat.say(thread, { note: 'Открытых вкладок нет' }, { rows: last });
    for (let from = 0; from < all.length; from += LIST_CHUNK) {
      const { lines, rows } = this.listPart(from);
      void this.chat.say(thread, { note: from ? undefined : 'Вкладки воркспейса', plain: lines }, { rows: from + LIST_CHUNK < all.length ? rows : [...rows, ...last] });
    }
  }

  private listPart(from: number): { lines: string; rows: Key[][] } {
    const part = this.ports.sessions.all().slice(from, from + LIST_CHUNK);
    const group = this.buttons.group();
    const keys = part.flatMap((info): Key[] => {
      const topic = this.data.topics.find((t) => t.key === this.topics.keyOf(info));
      if (topic) return [{ text: `CC${info.id}`, url: `https://t.me/${this.botName}/${topic.thread}` }];
      return info.state === 'exited' ? [] : [group.add(`CC${info.id} +`, ({ message }) => this.openTopic(info.id, message, from), true)];
    });
    const rows: Key[][] = [];
    for (let i = 0; i < keys.length; i += 4) rows.push(keys.slice(i, i + 4));
    return { lines: part.map((info) => `${this.topics.titleOf(info)} - ${stateOf(info)}`).join('\n'), rows };
  }

  private async openTopic(id: number, message: number, from: number): Promise<string | undefined> {
    const info = this.ports.sessions.info(id);
    if (!info) return 'Вкладка уже закрыта';
    const topic = await this.topics.open(info);
    if (!topic) return undefined;
    void this.chat.say(topic.thread, { note: `Тема вкладки CC${id}: ${stateOf(info)}. Твой текст отсюда уходит в её сессию` });
    const { lines, rows } = this.listPart(from);
    void this.chat.sender.send(() => this.chat.edit(message, { note: from ? undefined : 'Вкладки воркспейса', plain: lines }, from + LIST_CHUNK < this.ports.sessions.all().length ? rows : [...rows, this.menu('workspaces')])).catch(() => undefined);
    return undefined;
  }

  async press(callback: TgCallback): Promise<void> {
    const data = callback.data ?? '';
    const message = callback.message?.message_id ?? 0;
    try {
      if (data.startsWith(DELETE_PREFIX)) return this.chat.answer(callback.id, await this.topics.remove(Number(data.slice(DELETE_PREFIX.length))));
      const action = this.buttons.take(data);
      if (!action) {
        this.chat.answer(callback.id, data.startsWith(FULL_PREFIX) ? 'Текст больше не доступен' : 'Уже неактуально');
        if (message) this.chat.dropButtons(message, (key) => this.buttons.isLive(key));
        return;
      }
      this.chat.answer(callback.id, (await action({ message, thread: callback.message?.message_thread_id })) ?? undefined);
    } catch (error) {
      this.chat.answer(callback.id, `Не вышло: ${(error as Error).message}`);
    }
  }

  close(): void {
    this.asks.stop();
    this.general.stop();
    this.inbox.stop();
    this.notices.stop();
  }
}
