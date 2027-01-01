import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { actionText, type CyborgAction, type CyborgCard, type CyborgOutcome } from '../../shared/cyborg.ts';
import type { SessionInfo } from '../sessions.ts';
import type { CyborgDeps, Origin, Turn } from './ports.ts';
import type { CyborgStore } from './store.ts';
import { carriesRemote, CLOSE_TOOL, describe, OPEN_TOOL, OVERVIEW_TOOL, readAnswer, READ_TOOL, reasonOf, SEND_TOOL, validateClose, validateOpen, validateSendTo } from './tools.ts';

export const TURN_MAX = 10;
export const STREAK_MAX = 30;
export const CARD_TTL_MS = 10 * 60_000;
export const STREAK_TEXT = `Остановилась: ${STREAK_MAX} действий без вашего ответа`;

interface Result {
  what: string;
  outcome: CyborgOutcome;
}

interface Card {
  view: CyborgCard;
  origin: Origin;
  run(): Promise<Result[] | Draft>;
  timer: NodeJS.Timeout;
  settle?: (outcome: string) => void;
}

/** Действие до исполнения: карточка показывает его целиком. */
interface Draft {
  what: string;
  lines: string[];
  yes: string;
  no: string;
  text?: string;
  reason: string;
  run(): Promise<Result[] | Draft>;
}

const isDraft = (v: Result[] | Draft): v is Draft => !Array.isArray(v);

export const STATE_WORDS: Record<SessionInfo['state'], string> = { starting: 'запускается', working: 'работает', waiting: 'ждёт сообщения', asking: 'ждёт человека', exited: 'завершилась' };

const busy = (tab: SessionInfo): boolean => tab.state === 'working' || tab.state === 'starting' || tab.state === 'asking';
const dangerous = (tab: SessionInfo): boolean => busy(tab) || tab.queued > 0 || tab.link === 'offline';
const names = (ids: number[]): string => ids.map((id) => `CC${id}`).join(', ');
const originText = (origin: Origin): string => (origin.by === 'self' ? `сама${origin.tabs.length ? `, после события ${names(origin.tabs)}` : ''}` : 'по вашему сообщению');

const stateOf = (tab: SessionInfo): string => [tab.state === 'asking' && tab.reason ? tab.reason.toLowerCase() : STATE_WORDS[tab.state], tab.link === 'offline' ? 'нет связи с хостом' : ''].filter(Boolean).join(', ');

const textOf = (value: unknown, key: string): string | undefined => {
  const text = (value as Record<string, unknown> | null)?.[key];
  return typeof text === 'string' && text ? text : undefined;
};

export interface ActionHost {
  store(): CyborgStore | null;
  changed(): void;
  /** Вкладку закрывает сама сессия: её события рассказывать незачем. */
  closing(id: number): void;
}

/** Действия сессии Cyborg: пределы, карточки, исполнение и строки человеку. */
export class CyborgActions {
  private streak = 0;
  private streakTold = false;
  private remoteRead = false;
  private closedOne = false;
  private readonly cards = new Map<string, Card>();
  private readonly closing = new Set<number>();

  constructor(
    private readonly deps: CyborgDeps,
    private readonly host: ActionHost,
  ) {}

  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  /** Сообщение человека обнуляет всё, что копилось без него. */
  newSay(): void {
    this.streak = 0;
    this.streakTold = false;
    this.remoteRead = false;
    this.closedOne = false;
  }

  /** 30 действий без человека: дальше ждут его. */
  get exhausted(): boolean {
    return this.streak >= STREAK_MAX;
  }

  get views(): CyborgCard[] {
    return [...this.cards.values()].map((c) => c.view);
  }

  /** Процесс вкладки завершила сама сессия Cyborg. */
  closedByMe(id: number): boolean {
    return this.closing.delete(id);
  }

  dropCards(): void {
    for (const id of [...this.cards.keys()]) this.dropCard(id, 'Уже неактуально');
  }

  async call(turn: Turn, name: string, value: unknown): Promise<string> {
    if (name === OVERVIEW_TOOL) {
      const tabs = this.tabs();
      this.remoteRead ||= tabs.some(carriesRemote);
      return describe(this.deps.projects(), tabs, this.views.map((c) => c.title));
    }
    if (name === READ_TOOL) {
      const read = readAnswer(value, this.tabs());
      if (typeof read === 'string') throw new Error(read);
      this.remoteRead ||= !!read.tab.host;
      return read.text;
    }
    if (name === OPEN_TOOL) return this.act(turn, 1, this.openDraft(value), this.remoteRead);
    if (name === SEND_TOOL) {
      const draft = this.sendDraft(value);
      return this.act(turn, 1, draft, this.remoteRead && !draft.remote);
    }
    if (name === CLOSE_TOOL) {
      const draft = this.closeDraft(value);
      return this.act(turn, draft.tabs.length || 1, draft, draft.tabs.length > 1 || this.closedOne || draft.tabs.some(dangerous));
    }
    throw new Error(`инструмент ${name} недоступен этой сессии`);
  }

  private tabs(): SessionInfo[] {
    for (const { id } of this.deps.tabs.all()) this.deps.tabs.sync(id);
    return this.deps.tabs.all();
  }

  /** Одно действие: предел, отказ, карточка либо исполнение; строка человеку - в любом исходе. */
  private async act(turn: Turn, count: number, draft: (Draft & { problem?: undefined }) | { problem: string; what: string; reason: string; text?: string }, ask: boolean): Promise<string> {
    const { origin } = turn;
    if (draft.problem !== undefined) {
      this.log(origin, draft, { what: `${draft.what} - отказ: ${draft.problem}`, outcome: 'failed' });
      throw new Error(draft.problem);
    }
    const limit = this.limit(turn, count);
    if (limit) {
      this.log(origin, draft, { what: `${draft.what} - отказ: ${limit}`, outcome: 'failed' });
      throw new Error(limit);
    }
    turn.actions += count;
    this.streak += count;
    try {
      if (ask) {
        this.askCard(origin, draft);
        return 'Ждёт подтверждения человека: Cyborg показал ему карточку и исполнит сам по нажатию. Вызов не повторяй.';
      }
      const done = await draft.run();
      if (isDraft(done)) {
        this.askCard(origin, done);
        return 'Состояние сменилось, пока шёл вызов: ждёт подтверждения человека, исполнит Cyborg.';
      }
      for (const result of done) this.log(origin, draft, result);
      const failed = done.filter((r) => r.outcome === 'failed');
      if (failed.length) throw new Error(failed.map((r) => r.what).join('; '));
      return `${done.map((r) => r.what).join('; ')}. Человеку об этом сказано.`;
    } finally {
      this.stopStreak();
    }
  }

  private limit(turn: Turn, count: number): string | null {
    if (this.streak + count > STREAK_MAX) {
      this.stopStreak(true);
      return `предел ${STREAK_MAX} действий без сообщения человека: дождись его`;
    }
    return turn.actions + count > TURN_MAX ? `предел ${TURN_MAX} действий за ход: расскажи человеку, что осталось` : null;
  }

  private stopStreak(now = this.streak >= STREAK_MAX): void {
    if (!now || this.streakTold) return;
    this.streakTold = true;
    this.host.store()?.append({ at: this.now(), what: STREAK_TEXT, outcome: 'failed', origin: '' });
    this.say(STREAK_TEXT);
    this.host.changed();
  }

  private openDraft(value: unknown): Draft | { problem: string; what: string; reason: string; text?: string } {
    const reason = reasonOf(value);
    const valid = validateOpen(value, this.deps.projects());
    if (typeof valid === 'string') return { problem: valid, what: 'Вкладка не открыта', reason, text: textOf(value, 'task') };
    const { project, repo, task } = valid;
    const place = `${project.name} · ${path.basename(repo)}`;
    return {
      what: `Открыть вкладку в ${place}`,
      lines: [`Проект ${project.name}, каталог ${repo}`],
      yes: 'Отправить',
      no: 'Не отправлять',
      text: task,
      reason,
      run: async () => {
        const again = validateOpen(value, this.deps.projects());
        if (typeof again === 'string') return [{ what: `Вкладка в ${place} не открыта: ${again}`, outcome: 'failed' }];
        try {
          const id = await this.deps.tabs.open(project.id, repo, `[Cyborg] ${task}`);
          return [{ what: `Открыта вкладка CC${id} в ${place}`, outcome: 'done' }];
        } catch (error) {
          return [{ what: `Вкладка в ${place} не открыта: ${(error as Error).message}`, outcome: 'failed' }];
        }
      },
    };
  }

  private sendDraft(value: unknown): (Draft & { remote: boolean }) | { problem: string; what: string; reason: string; text?: string; remote: boolean } {
    const reason = reasonOf(value);
    const valid = validateSendTo(value, this.tabs());
    const target = (value as { id?: unknown } | null)?.id;
    if (typeof valid === 'string') return { problem: valid, what: `Сообщение для CC${Number.isInteger(target) ? target : '?'} не отправлено`, reason, text: textOf(value, 'message'), remote: false };
    const { tab, message } = valid;
    return {
      what: `Отправить сообщение вкладке ${this.titleOf(tab)}`,
      lines: [`${this.titleOf(tab)}: ${stateOf(tab)}`],
      yes: 'Отправить',
      no: 'Не отправлять',
      text: message,
      reason,
      remote: !!tab.host,
      run: async () => {
        const again = validateSendTo({ id: tab.id, message }, this.tabs());
        if (typeof again === 'string') return [{ what: `Сообщение для CC${tab.id} не отправлено: ${again}`, outcome: 'failed' }];
        try {
          const sent = await this.deps.tabs.say(tab.id, `[Cyborg → CC${tab.id}] ${message}`);
          return [{ what: `${sent === 'queued' ? 'В очередь' : 'Отправлено'} вкладке ${this.titleOf(tab)}`, outcome: 'done' }];
        } catch (error) {
          return [{ what: `Сообщение для CC${tab.id} не отправлено: ${(error as Error).message}`, outcome: 'failed' }];
        }
      },
    };
  }

  private closeDraft(value: unknown): (Draft & { tabs: SessionInfo[] }) | { problem: string; what: string; reason: string; tabs: SessionInfo[] } {
    const valid = validateClose(value, this.tabs());
    if (typeof valid === 'string') return { problem: valid, what: 'Вкладки не закрыты', reason: reasonOf(value), tabs: [] };
    return this.closeOf(valid, reasonOf(value));
  }

  private closeOf(tabs: SessionInfo[], reason: string): Draft & { tabs: SessionInfo[] } {
    const warned = new Set(tabs.filter(dangerous).map((t) => t.id));
    return {
      what: `Закрыть ${tabs.length > 1 ? 'вкладки' : 'вкладку'} ${names(tabs.map((t) => t.id))}`,
      lines: tabs.map((t) => `${this.titleOf(t)}: ${stateOf(t)}${t.queued ? `, в очереди сообщений: ${t.queued}` : ''}${busy(t) ? ' - работа оборвётся' : ''}`),
      yes: 'Закрыть',
      no: 'Оставить',
      reason,
      tabs,
      run: async () => {
        const now = this.tabs();
        const present = tabs.map((t) => now.find((n) => n.id === t.id)).filter((t) => t !== undefined);
        // О том, что работа оборвётся, человек ещё не знает.
        if (present.some((t) => dangerous(t) && !warned.has(t.id))) return this.closeOf(present, reason);
        this.closedOne = true;
        const gone = tabs.filter((t) => !present.some((p) => p.id === t.id)).map((t): Result => ({ what: `Вкладка CC${t.id} уже закрыта`, outcome: 'done' }));
        return [...gone, ...(await Promise.all(present.map((t) => this.closeTab(t))))];
      },
    };
  }

  private async closeTab(tab: SessionInfo): Promise<Result> {
    const title = this.titleOf(tab);
    this.closing.add(tab.id);
    this.host.closing(tab.id);
    try {
      const left = await this.deps.tabs.close(tab.id);
      return { what: `Закрыта вкладка ${title}${left ? `: ${left}` : ''}`, outcome: 'done' };
    } catch (error) {
      this.closing.delete(tab.id);
      return { what: `Вкладка ${title} не закрыта: ${(error as Error).message}`, outcome: 'failed' };
    }
  }

  private titleOf(tab: SessionInfo): string {
    const project = this.deps.projects().find((p) => p.id === tab.project)?.name;
    return [`CC${tab.id}`, project, tab.ref ?? tab.summary ?? path.basename(tab.dirs[0] ?? ''), tab.host].filter(Boolean).join(' · ');
  }

  // --- Карточки

  private askCard(origin: Origin, draft: Draft): void {
    const id = randomUUID();
    const view: CyborgCard = {
      id,
      title: `${draft.what}?`,
      lines: draft.lines,
      ...(origin.by === 'self' && draft.reason ? { reason: draft.reason } : {}),
      ...(draft.text ? { text: draft.text } : {}),
      yes: draft.yes,
      no: draft.no,
      until: this.now() + CARD_TTL_MS,
    };
    const timer = setTimeout(() => this.expire(id), CARD_TTL_MS);
    timer.unref?.();
    const card: Card = { view, origin, run: draft.run, timer };
    this.cards.set(id, card);
    this.showCard(card);
    this.host.changed();
  }

  private showCard(card: Card): void {
    const { view, origin } = card;
    if (origin.by === 'window') return;
    const topic = this.deps.topic();
    const silent = origin.by === 'self' && this.deps.away() === false;
    if (!topic) return this.desktop('Сессия Cyborg ждёт подтверждения', view.title);
    if (topic.reasonOnly()) return topic.note(`${view.title} Подтверди в окне «Сессия Cyborg»`, { silent });
    card.settle = topic.card(view, { silent }, (yes) => this.press(view.id, yes));
  }

  private dropCard(id: string, outcome: string): Card | undefined {
    const card = this.cards.get(id);
    if (!card) return undefined;
    clearTimeout(card.timer);
    this.cards.delete(id);
    card.settle?.(outcome);
    return card;
  }

  private expire(id: string): void {
    const card = this.dropCard(id, 'Срок подтверждения вышел');
    if (card) this.log(card.origin, { reason: card.view.reason, text: card.view.text }, { what: `${card.view.title.slice(0, -1)} - не подтверждено за 10 минут`, outcome: 'declined' });
  }

  /** Решение человека из окна или темы; строка - почему нажатие не исполнено. */
  press(id: string, yes: boolean): string | undefined {
    const known = this.cards.get(id);
    if (known && this.now() >= known.view.until) this.expire(id);
    const card = this.dropCard(id, yes ? 'Подтверждено' : 'Отказано');
    if (!card) return 'Уже неактуально';
    const about = { reason: card.view.reason, text: card.view.text };
    const what = card.view.title.slice(0, -1);
    if (!yes) this.log(card.origin, about, { what: `${what} - вы отказали`, outcome: 'declined' });
    else
      void card.run().then(
        (done) => {
          if (isDraft(done)) this.askCard(card.origin, done);
          else for (const result of done) this.log(card.origin, about, result);
        },
        (error) => this.log(card.origin, about, { what: `${what} - не вышло: ${(error as Error).message}`, outcome: 'failed' }),
      );
    this.host.changed();
    return undefined;
  }

  // --- Слова человеку

  private log(origin: Origin, { reason, text }: { reason?: string; text?: string }, { what, outcome }: Result): void {
    const action: CyborgAction = {
      at: this.now(),
      what,
      outcome,
      origin: originText(origin),
      ...(origin.by === 'self' && reason ? { reason } : {}),
      ...(text ? { text } : {}),
    };
    this.host.store()?.append(action);
    const topic = this.deps.topic();
    if (origin.by !== 'window') {
      if (topic) topic.action(action, { silent: origin.by === 'self' && this.deps.away() === false });
      else if (origin.by === 'self') this.desktop('Сессия Cyborg', actionText(action));
    }
    this.host.changed();
  }

  /** Слово самого Cyborg: в общую тему, без бота - уведомлением. */
  say(text: string): void {
    const topic = this.deps.topic();
    if (topic) topic.note(text, { silent: this.deps.away() === false });
    else this.desktop('Сессия Cyborg', text);
  }

  desktop(title: string, body: string): void {
    if (!this.deps.watched()) this.deps.notify(title, body);
  }
}
