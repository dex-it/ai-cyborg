import { actionText, type CyborgAction, type CyborgCard } from '../../shared/cyborg.ts';
import type { HumanMessage } from '../human-message.ts';
import { FULL_PREFIX, type Buttons, type Key } from './buttons.ts';
import type { Body, Chat } from './chat.ts';
import { tailOf } from './text.ts';

const TYPING_MS = 4500;
const CARD_MAX = 2500;
const ABOUT_MAX = 3500;
const FILE = 'Cyborg.md';
const HIDDEN = 'Содержимое выключено в «Настройки → Telegram»';

/** Кому уходит текст общей темы: сессия Cyborg. */
export interface Dispatcher {
  readonly enabled: boolean;
  sayHuman(text: string, message: HumanMessage, replyTo?: number): void;
  recall(message: HumanMessage): boolean;
  /** Бот снова у этого окна. */
  topicBack(): void;
}

interface Say {
  silent?: boolean;
}

/** Общая тема глазами сессии Cyborg: её ответы, строки действий и карточки. */
export class GeneralTopic {
  private timer: NodeJS.Timeout | null = null;
  private stopped = false;

  constructor(
    private readonly chat: Chat,
    private readonly buttons: Buttons,
    readonly reasonOnly: () => boolean,
  ) {}

  get human(): number {
    return this.chat.id;
  }

  note(text: string, { silent }: Say = {}): void {
    void this.chat.say(undefined, { note: text }, { silent });
  }

  answer(text: string, { silent }: Say = {}): void {
    void this.chat.full(undefined, text, FILE, () => !this.reasonOnly(), silent).catch(() => {
      if (!this.stopped && !this.reasonOnly()) this.note('Ответ сессии Cyborg не отправлен, он в её окне');
    });
  }

  action(action: CyborgAction, { silent }: Say = {}): void {
    const text = action.text ?? '';
    const tail = tailOf(text);
    // Строка могла ждать связи, а настройка за это время - смениться.
    const body = (): Body => (this.reasonOnly() ? { note: actionText({ ...action, reason: undefined }) } : { note: actionText(action), plain: tail.text });
    void this.chat.say(undefined, body, { silent, rows: tail.cut && !this.reasonOnly() ? [[this.fullKey(text)]] : [] });
  }

  private fullKey(text: string): Key {
    const show = async (): Promise<string | undefined> => {
      if (this.reasonOnly()) return HIDDEN;
      await this.chat.full(undefined, text, FILE, () => !this.reasonOnly(), false, 'plain');
      return undefined;
    };
    return this.buttons.group().add('Показать полностью', show, true, FULL_PREFIX);
  }

  /** Возвращает снятие карточки с исходом. */
  card(card: CyborgCard, { silent }: Say, press: (yes: boolean) => string | undefined): (outcome: string) => void {
    const group = this.buttons.group();
    const text = card.text ?? '';
    const about = [card.lines.join('\n'), card.reason ? `Причина: ${card.reason}` : ''].filter(Boolean).join('\n\n');
    const long = about.length + text.length > CARD_MAX;
    const body = (note: string, until?: string): Body => (this.reasonOnly() ? { note } : { note, plain: [about, long ? 'Текст - сообщением выше' : text, until].filter(Boolean).join('\n\n') });
    let message: number | undefined;
    let end = '';
    const retire = (): void => {
      if (message !== undefined) void this.chat.sender.send(() => this.chat.edit(message as number, body(`${card.title} ${end}`))).catch(() => undefined);
    };
    const show = async (): Promise<void> => {
      const valid = (): boolean => !end && !this.reasonOnly();
      // Урезанный перечень скрыл бы, что решает кнопка.
      if (about.length > ABOUT_MAX) throw new Error('карточка не помещается в сообщение');
      if (long && text) await this.chat.full(undefined, text, FILE, valid, silent, 'plain');
      if (end) return;
      const rows = [[group.add(card.yes, () => press(true)), group.add(card.no, () => press(false))]];
      message = await this.chat.say(undefined, body(card.title, 'Решить можно 10 минут'), { rows, silent, valid });
      if (message === undefined) throw new Error('карточка не отправлена');
      if (end) retire();
    };
    void show().catch(() => {
      group.close();
      if (!end && !this.stopped) this.note(`${card.title} Показать целиком не вышло: реши в окне «Сессия Cyborg»`, { silent });
    });
    return (outcome) => {
      end = outcome;
      group.close();
      retire();
    };
  }

  /** «Печатает» держится у Telegram 5 секунд: пока идёт ход, повторяется. */
  typing(on: boolean): void {
    if (!on || this.stopped) {
      if (this.timer) clearInterval(this.timer);
      this.timer = null;
      return;
    }
    if (this.timer) return;
    const tell = (): void => void this.chat.api.call('sendChatAction', { chat_id: this.chat.id, action: 'typing' }).catch(() => undefined);
    tell();
    this.timer = setInterval(tell, TYPING_MS);
    this.timer.unref?.();
  }

  stop(): void {
    this.typing(false);
    this.stopped = true;
  }
}
