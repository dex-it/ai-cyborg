export const API_ORIGIN = 'https://api.telegram.org';
const CALL_TIMEOUT_MS = 30_000;
const MAX_RETRY_AFTER_S = 3600;

export type Fetch = (url: string, init: { method: string; body: FormData | string; headers?: Record<string, string>; signal: AbortSignal }) => Promise<{ status: number; headers: { get(name: string): string | null }; text(): Promise<string> }>;

export interface TgUser {
  id: number;
  is_bot?: boolean;
  first_name?: string;
  last_name?: string;
  username?: string;
  has_topics_enabled?: boolean;
  allows_users_to_create_topics?: boolean;
}

export interface TgMessage {
  message_id: number;
  message_thread_id?: number;
  is_topic_message?: boolean;
  date: number;
  from?: TgUser;
  chat: { id: number; type: string };
  text?: string;
  forum_topic_created?: unknown;
  forum_topic_edited?: unknown;
}

export interface TgCallback {
  id: string;
  from: TgUser;
  message?: TgMessage;
  data?: string;
}

export interface TgUpdate {
  update_id: number;
  message?: TgMessage;
  callback_query?: TgCallback;
}

/** Отказ Bot API; code 0 - ответа нет: сеть, срок, не JSON. */
export class TelegramError extends Error {
  constructor(
    readonly code: number,
    message: string,
    readonly retryAfterMs = 0,
  ) {
    super(message);
  }

  /** Повтор имеет смысл: сеть, сервер или просьба подождать. */
  get transient(): boolean {
    return this.code === 0 || this.code === 429 || this.code >= 500;
  }
}

export interface TelegramPort {
  call<T>(method: string, params?: Record<string, unknown>, options?: { timeoutMs?: number; signal?: AbortSignal }): Promise<T>;
  sendFile(chat: number, thread: number | undefined, name: string, content: string): Promise<TgMessage>;
  /** Часы Telegram по заголовку Date: возраст сообщения не зависит от часов машины. */
  now(): number;
}

export class TelegramApi implements TelegramPort {
  private skewMs = 0;

  constructor(
    private readonly token: string,
    private readonly fetch: Fetch,
  ) {}

  now(): number {
    return Date.now() + this.skewMs;
  }

  call<T>(method: string, params: Record<string, unknown> = {}, options: { timeoutMs?: number; signal?: AbortSignal } = {}): Promise<T> {
    return this.request<T>(method, JSON.stringify(params), { 'content-type': 'application/json' }, options);
  }

  sendFile(chat: number, thread: number | undefined, name: string, content: string): Promise<TgMessage> {
    const form = new FormData();
    form.set('chat_id', String(chat));
    if (thread !== undefined) form.set('message_thread_id', String(thread));
    form.set('document', new Blob([content], { type: 'text/markdown' }), name);
    return this.request<TgMessage>('sendDocument', form, undefined, {});
  }

  private async request<T>(method: string, body: FormData | string, headers: Record<string, string> | undefined, options: { timeoutMs?: number; signal?: AbortSignal }): Promise<T> {
    const limit = AbortSignal.timeout(options.timeoutMs ?? CALL_TIMEOUT_MS);
    const signal = options.signal ? AbortSignal.any([options.signal, limit]) : limit;
    let status: number;
    let text: string;
    try {
      const response = await this.fetch(`${API_ORIGIN}/bot${this.token}/${method}`, { method: 'POST', body, ...(headers ? { headers } : {}), signal });
      status = response.status;
      const date = Date.parse(response.headers.get('date') ?? '');
      if (date) this.skewMs = Math.abs(date - Date.now()) < 2000 ? 0 : date - Date.now();
      text = await response.text();
    } catch (error) {
      if (options.signal?.aborted) throw new TelegramError(0, 'запрос отменён');
      throw new TelegramError(0, limit.aborted ? 'Telegram не ответил вовремя' : `нет связи с Telegram (${this.scrub(networkReason(error))})`);
    }
    let reply: { ok?: boolean; result?: T; description?: string; parameters?: { retry_after?: number } };
    try {
      reply = JSON.parse(text);
    } catch {
      throw new TelegramError(status >= 400 ? status : 0, `ответ Telegram не разобран (${status})`);
    }
    if (reply?.ok === true) return reply.result as T;
    const wait = Number(reply?.parameters?.retry_after);
    throw new TelegramError(status >= 400 ? status : 0, this.scrub(String(reply?.description ?? `ошибка ${status}`)).slice(0, 300), wait > 0 ? Math.min(wait, MAX_RETRY_AFTER_S) * 1000 : 0);
  }

  // Адрес запроса содержит токен, и сетевой стек вправе привести его в тексте ошибки.
  private scrub(text: string): string {
    return text.split(this.token).join('***').split(encodeURIComponent(this.token)).join('***');
  }
}

function networkReason(error: unknown): string {
  const { message, cause } = (error ?? {}) as { message?: string; cause?: { code?: string } };
  return String(cause?.code ?? message ?? error).replace(/https?:\/\/\S+/g, 'адрес').slice(0, 120);
}
