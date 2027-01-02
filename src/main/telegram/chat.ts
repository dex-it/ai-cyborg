import { TelegramError, type TelegramPort, type TgMessage } from './api.ts';
import { keyboard, type Key } from './buttons.ts';
import type { Sender } from './sender.ts';
import { escapeHtml, MAX_PARTS, MESSAGE_MAX, splitPlain, splitText, toHtml } from './text.ts';

export interface PostOptions {
  rows?: Key[][];
  replyTo?: number;
  silent?: boolean;
}

/** Текст сообщения: note - строка Cyborg, markdown - текст сессии, plain - текст без разметки. */
export interface Body {
  note?: string;
  markdown?: string;
  plain?: string;
  /** Урезанным не отправлять: отказ вместо обрезки. */
  exact?: boolean;
}

const html = (body: Body): string => [body.note ? `<b>${escapeHtml(body.note)}</b>` : '', body.markdown ? toHtml(body.markdown) : '', body.plain ? escapeHtml(body.plain) : ''].filter(Boolean).join('\n\n');
const plain = (body: Body): string => [body.note, body.markdown, body.plain].filter(Boolean).join('\n\n');

const isBadRequest = (error: unknown, pattern: RegExp): boolean => error instanceof TelegramError && error.code === 400 && pattern.test(error.message);

/** Тему удалили в Telegram. */
export const isTopicGone = (error: unknown): boolean => isBadRequest(error, /thread not found|TOPIC_(?:DELETED|ID_INVALID|CLOSED)|topic.*(?:deleted|not found)/i);

/** Ответ на сообщение человека, который меняется вместе с исходом. */
export class StatusLine {
  private message?: number;
  /** Человеку уже что-то сказано: исход дописывается туда же. */
  used = false;
  private want: { body: Body; rows: Key[][] } = { body: {}, rows: [] };

  constructor(
    private readonly chat: Chat,
    private readonly thread: number | undefined,
    private readonly replyTo: number,
  ) {}

  set(body: Body, rows: Key[][] = []): Promise<unknown> {
    this.want = { body, rows };
    this.used = true;
    return this.chat.sender
      .send(
        async () => {
          const want = this.want;
          if (this.message === undefined) this.message = await this.chat.post(this.thread, want.body, { rows: want.rows, replyTo: this.replyTo, silent: true });
          else await this.chat.edit(this.message, want.body, want.rows);
        },
        { key: `status:${this.replyTo}` },
      )
      .catch(() => undefined);
  }
}

/** Чат привязанного человека. post и edit обращаются к Telegram сразу, остальное идёт очередью отправки. */
export class Chat {
  /** Кнопки, которые сейчас видны под сообщением. */
  private readonly shown = new Map<number, Key[]>();

  constructor(
    readonly api: TelegramPort,
    readonly sender: Sender,
    readonly id: number,
  ) {}

  async post(thread: number | undefined, body: Body, options: PostOptions = {}): Promise<number> {
    const params = {
      chat_id: this.id,
      ...(thread !== undefined ? { message_thread_id: thread } : {}),
      link_preview_options: { is_disabled: true },
      ...(options.rows?.length ? { reply_markup: keyboard(options.rows) } : {}),
      ...(options.replyTo ? { reply_parameters: { message_id: options.replyTo, allow_sending_without_reply: true } } : {}),
      ...(options.silent ? { disable_notification: true } : {}),
    };
    const { message_id: message } = await this.formatted<TgMessage>('sendMessage', params, body);
    this.show(message, options.rows ?? []);
    return message;
  }

  private show(message: number, rows: Key[][]): void {
    if (rows.length) this.shown.set(message, rows.flat());
    else this.shown.delete(message);
  }

  async edit(message: number, body: Body, rows: Key[][] = []): Promise<void> {
    await this.formatted('editMessageText', { chat_id: this.id, message_id: message, link_preview_options: { is_disabled: true }, reply_markup: keyboard(rows) }, body).catch((error) => {
      if (!isBadRequest(error, /not modified|not found|can't be edited/i)) throw error;
    });
    this.show(message, rows);
  }

  // Ошибка разметки не должна терять сообщение.
  private async formatted<T>(method: string, params: Record<string, unknown>, body: Body): Promise<T> {
    try {
      return await this.api.call<T>(method, { ...params, text: html(body), parse_mode: 'HTML' });
    } catch (error) {
      if (!isBadRequest(error, /parse entities|too long|entity/i)) throw error;
      const text = plain(body);
      if (body.exact && text.length > MESSAGE_MAX) throw error;
      return this.api.call<T>(method, { ...params, text: text.slice(0, MESSAGE_MAX) });
    }
  }

  /** Отправка очередью; отказ Telegram, который повтором не исправить, остаётся без сообщения. */
  say(thread: number | undefined, body: Body | (() => Body), options: PostOptions & { valid?: () => boolean } = {}): Promise<number | undefined> {
    return this.sender.send(() => this.post(thread, typeof body === 'function' ? body() : body, options), { valid: options.valid }).catch(() => undefined);
  }

  /** isLive - кнопка ещё действует: нажатие на прежнюю, дошедшее с опозданием, новых не снимает. */
  dropButtons(message: number, isLive: (data: string) => boolean = () => false): void {
    const drop = async (): Promise<void> => {
      if (this.shown.get(message)?.some(({ data }) => data && isLive(data))) return;
      await this.api.call('editMessageReplyMarkup', { chat_id: this.id, message_id: message, reply_markup: keyboard([]) });
      this.shown.delete(message);
    };
    void this.sender.send(drop).catch(() => undefined);
  }

  answer(callback: string, text?: string): void {
    void this.sender.send(() => this.api.call('answerCallbackQuery', { callback_query_id: callback, ...(text ? { text: text.slice(0, 200) } : {}) })).catch(() => undefined);
  }

  /** Текст целиком: сообщениями подряд либо файлом. Отклоняется, если хоть одна часть не дошла. */
  async full(thread: number | undefined, text: string, fileName: string, valid?: () => boolean, silent = false, as: 'markdown' | 'plain' = 'markdown'): Promise<void> {
    const parts = as === 'plain' ? splitPlain(text) : splitText(text);
    if (parts.length > MAX_PARTS) {
      if (!(await this.sender.send(() => this.api.sendFile(this.id, thread, fileName, text), { valid }))) throw new Error('файл не отправлен');
      return;
    }
    for (const part of parts) {
      const sent = await this.sender.send(() => this.post(thread, { [as]: part, exact: true }, { silent }), { valid });
      if (sent === undefined) throw new Error('текст не отправлен');
    }
  }
}
