import type { SessionInfo } from '../sessions.ts';
import type { TelegramSettings } from '../../shared/telegram.ts';
import { FULL_PREFIX, type Buttons, type Key } from './buttons.ts';
import type { Body, Chat } from './chat.ts';
import type { BotPorts } from './ports.ts';
import { tailOf } from './text.ts';
import type { Topics } from './topics.ts';

const PRESENCE_POLL_MS = 5000;
/** Запрос с кнопками приходит отдельным путём и чуть позже события об ожидании: без паузы о нём сказали бы дважды. */
export const ASK_GRACE_MS = 1500;
const LABEL_TTL_MS = 60_000;
export const STALLED_TEXT = 'Сессия не началась: скорее всего, Claude Code спрашивает о доверии к папке. Ответь в окне Cyborg';

interface Notice {
  info: SessionInfo;
  note: string;
  /** Строка вместо note при «Только причина», если в note есть текст сессии. */
  brief?: string;
  /** Ответ сессии целиком. */
  text?: string;
  /** Повод ещё в силе. */
  live(): boolean;
  send?(body: Body, rows: Key[][]): Promise<unknown>;
}

export interface ExitEvent {
  id: number;
  exitCode: number;
  reason?: string;
  /** Вкладку закрыли: ненулевой код - следствие этого. */
  closed?: boolean;
}

/** Сообщения о сессиях, которые закончили ход, ждут человека или сдали итог. */
export class Notices {
  private readonly pending = new Map<number | string, Notice>();
  /** Почему ожидание решается только в окне: названо точнее события Claude Code. */
  private readonly labels = new Map<number, { text: string; at: number }>();
  /** О запросах этой вкладки бот говорит сообщениями с кнопками. */
  covered: (id: number) => boolean = () => false;
  /** Текущее ожидание сессии: новый объект на каждое. */
  private readonly waits = new Map<number, { state: string; reason: string }>();
  private readonly rounds = new Map<number, number>();
  private readonly seen = new Map<number, SessionInfo>();
  private timer: NodeJS.Timeout | null = null;
  /** Бот заблокирован: сообщения не копятся. */
  muted = false;
  private stopped = false;

  constructor(
    private readonly chat: Chat,
    private readonly topics: Topics,
    private readonly buttons: Buttons,
    private readonly ports: BotPorts,
    private readonly settings: () => TelegramSettings,
    private readonly graceMs: number = ASK_GRACE_MS,
  ) {
    for (const info of ports.sessions.all()) this.note(info);
  }

  private note(info: SessionInfo): void {
    this.seen.set(info.id, info);
    this.topics.keyOf(info);
  }

  activity(id: number, event: string | undefined): void {
    if (event === 'UserPromptSubmit') this.rounds.set(id, (this.rounds.get(id) ?? 0) + 1);
    // Событие приходит до смены состояния сессии.
    queueMicrotask(() => {
      const info = this.ports.sessions.info(id);
      if (!info) return;
      this.note(info);
      if (this.waits.get(id)?.state !== info.state) this.waits.delete(id);
      if (this.pending.get(id)?.live() === false) this.pending.delete(id);
    });
  }

  label(id: number, text: string): void {
    this.labels.set(id, { text, at: Date.now() });
  }

  /** Запрос сессии, который покажет show. */
  ask(key: string, info: SessionInfo, live: () => boolean, show: () => Promise<unknown>): void {
    this.offer({ info, note: '', live, send: show }, true, key);
  }

  waiting(id: number, reason: string): void {
    const info = this.ports.sessions.info(id);
    if (!info) return;
    this.note(info);
    if (info.state !== 'asking' || info.host || !this.graceMs) return this.expect(id, reason);
    setTimeout(() => !this.stopped && this.ports.sessions.info(id)?.state === 'asking' && this.expect(id, reason), this.graceMs).unref?.();
  }

  /** claude запущен, а сессия не началась. */
  stalled(id: number): void {
    const info = this.ports.sessions.info(id);
    if (info?.state !== 'starting') return;
    this.note(info);
    this.offer({ info, note: STALLED_TEXT, live: () => this.ports.sessions.info(id)?.state === 'starting' });
  }

  private expect(id: number, event: string): void {
    const info = this.ports.sessions.info(id);
    if (!info) return;
    const asking = info.state === 'asking';
    const label = asking ? this.labels.get(id) : undefined;
    this.labels.delete(id);
    const named = label && Date.now() - label.at < LABEL_TTL_MS ? label.text : undefined;
    if (asking && !named && this.covered(id)) return;
    const reason = named ?? event;
    const before = this.waits.get(id);
    if (asking && before?.state === 'asking' && before.reason === reason) return;
    const wait = { state: info.state as string, reason };
    this.waits.set(id, wait);
    this.offer({
      info,
      note: asking ? `${reason}: ответь в окне Cyborg` : reason,
      text: asking ? undefined : info.lastAnswer,
      live: () => this.waits.get(id) === wait && this.ports.sessions.info(id)?.state === wait.state,
    });
  }

  /** Что со вкладкой сейчас: пока бот был у другого воркспейса, о ней не сообщалось. */
  async snapshot(id: number, state: (info: SessionInfo) => string): Promise<void> {
    const now = (): SessionInfo | null => this.ports.sessions.info(id);
    await this.chat.sender
      .send(
        async () => {
          const info = now() as SessionInfo;
          const { body, rows } = this.render({ info, note: state(info), text: info.state === 'waiting' ? info.lastAnswer : undefined, live: () => true });
          await this.topics.post(info, body, { rows, silent: true });
        },
        { valid: () => !this.muted && !!now() },
      )
      .catch(() => undefined);
  }

  report(id: number, note: string, text: string): void {
    const info = this.ports.sessions.info(id) ?? this.seen.get(id);
    if (!info) return;
    const round = this.rounds.get(id);
    this.offer({ info, note, brief: 'Сессия сдала итог', text, live: () => this.rounds.get(id) === round && !!this.ports.sessions.info(id) });
  }

  exit({ id, exitCode, reason, closed }: ExitEvent): void {
    this.pending.delete(id);
    this.waits.delete(id);
    const tab = this.ports.sessions.info(id);
    const info = tab ?? this.seen.get(id);
    const topic = this.topics.of(id);
    if (!tab) this.seen.delete(id);
    const crashed = exitCode !== 0 && !closed && (!!tab || !!info?.host);
    if (!crashed || !info) {
      if (topic) this.topics.close(topic, { note: tab ? 'Сессия завершилась' : `Вкладка закрыта${reason ? `: ${reason}` : ''}` });
      return;
    }
    const notice: Notice = {
      info: { ...info, state: 'exited' },
      note: reason ? `Сессия завершилась: ${reason}` : `Сессия завершилась с кодом ${exitCode}`,
      text: info.lastAnswer,
      live: () => !tab || !!this.ports.sessions.info(id),
      send: async (body, rows) => {
        const opened = this.topics.of(id) ?? (await this.topics.open(notice.info));
        if (opened) this.topics.close(opened, body, rows);
      },
    };
    if (topic) this.send(notice);
    else this.offer(notice, !!tab);
  }

  /** keep - человек за компьютером: сообщение ждёт его ухода. */
  private offer(notice: Notice, keep = true, key: number | string = notice.info.id): void {
    if (this.settings().when === 'always' || this.ports.away() !== false) return this.send(notice, key);
    if (!keep) return;
    this.pending.set(key, notice);
    this.timer ??= setInterval(() => this.flush(), PRESENCE_POLL_MS);
    this.timer.unref?.();
  }

  flush(): void {
    for (const [id, notice] of this.pending) if (!notice.live()) this.pending.delete(id);
    if (this.pending.size && (this.settings().when === 'always' || this.ports.away() !== false)) {
      const ready = [...this.pending];
      this.pending.clear();
      for (const [key, notice] of ready) this.send(notice, key);
    }
    if (!this.pending.size) this.stopTimer();
  }

  private send(notice: Notice, key: number | string = notice.info.id): void {
    this.pending.delete(key);
    if (this.muted) return;
    if (notice.send) {
      const { body, rows } = this.render(notice);
      void notice.send(body, rows).catch(() => undefined);
      return;
    }
    void this.chat.sender
      .send(
        () => {
          const { body, rows } = this.render(notice);
          return this.topics.post(notice.info, body, { rows });
        },
        { key: `notice:${notice.info.id}`, valid: () => !this.muted && notice.live() },
      )
      .catch(() => undefined);
  }

  private render({ info, note, brief, text }: Notice): { body: Body; rows: Key[][] } {
    if (this.settings().content === 'reason') return { body: { note: brief ?? note }, rows: [] };
    if (!text?.trim()) return { body: { note }, rows: [] };
    const tail = tailOf(text);
    return { body: { note, markdown: tail.text }, rows: tail.cut ? [[this.fullKey(text, `CC${info.id}.md`)]] : [] };
  }

  private fullKey(text: string, name: string): Key {
    return this.buttons.group().add(
      'Показать полностью',
      async ({ thread }) => {
        if (this.settings().content === 'reason') return 'Содержимое ответов выключено в «Настройки → Telegram»';
        await this.chat.full(thread, text, name, () => this.settings().content !== 'reason');
      },
      true,
      FULL_PREFIX,
    );
  }

  private stopTimer(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  stop(): void {
    this.stopped = true;
    this.pending.clear();
    this.stopTimer();
  }
}
