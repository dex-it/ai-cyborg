import { TelegramError } from './api.ts';

export const MAX_BACKOFF_MS = 60_000;
const MAX_QUEUE = 300;

export const backoffMs = (attempt: number): number => Math.min(1000 * 2 ** attempt, MAX_BACKOFF_MS);

interface Job {
  key?: string;
  run(): Promise<void>;
  /** false - сообщение устарело, пока ждало связи. */
  valid(): boolean;
  drop(): void;
  started?: boolean;
}

export interface SenderEvents {
  offline(reason: string): void;
  online(): void;
  /** 401, 403, 409: решает служба бота, очередь стоит. */
  fatal(error: TelegramError): void;
}

/** Исходящие по одному: порядок в чате сохраняется, обрыв связи их не теряет, устаревшее не уходит. */
export class Sender {
  private queue: Job[] = [];
  private running = false;
  private stopped = false;
  private wake: (() => void) | null = null;

  constructor(private readonly events: SenderEvents) {}

  /** undefined - не отправлено: устарело, заменено или бот остановлен. Отказ Telegram - исключение. */
  send<T>(run: () => Promise<T>, options: { key?: string; valid?: () => boolean } = {}): Promise<T | undefined> {
    if (this.stopped) return Promise.resolve(undefined);
    return new Promise((resolve, reject) => {
      if (options.key) {
        const old = this.queue.find((j) => j.key === options.key && !j.started);
        if (old) {
          this.queue.splice(this.queue.indexOf(old), 1);
          old.drop();
        }
      }
      if (this.queue.length >= MAX_QUEUE) this.queue.splice(1, 1)[0]?.drop();
      this.queue.push({
        key: options.key,
        valid: options.valid ?? (() => true),
        drop: () => resolve(undefined),
        run: () => run().then(resolve, (error) => {
          if (error instanceof TelegramError && (error.transient || isFatal(error))) throw error;
          reject(error);
        }),
      });
      void this.pump();
    });
  }

  stop(): void {
    this.stopped = true;
    for (const job of this.queue.splice(0)) job.drop();
    this.wake?.();
  }

  private async pump(): Promise<void> {
    if (this.running) return;
    this.running = true;
    let attempt = 0;
    while (this.queue.length && !this.stopped) {
      const job = this.queue[0];
      if (!job.valid()) {
        this.queue.shift();
        job.drop();
        continue;
      }
      job.started = true;
      try {
        await job.run();
        this.queue.shift();
        if (attempt) this.events.online();
        attempt = 0;
      } catch (error) {
        if (!(error instanceof TelegramError)) {
          this.queue.shift();
          continue;
        }
        if (isFatal(error)) {
          this.queue.shift();
          job.drop();
          this.events.fatal(error);
          continue;
        }
        job.started = false;
        if (error.code !== 429) this.events.offline(error.message);
        await this.pause(error.retryAfterMs || backoffMs(attempt++));
      }
    }
    this.running = false;
  }

  private pause(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const timer = setTimeout(resolve, ms);
      timer.unref?.();
      this.wake = () => {
        clearTimeout(timer);
        resolve();
      };
    });
  }
}

const isFatal = (error: TelegramError): boolean => error.code === 401 || error.code === 403 || error.code === 409;
