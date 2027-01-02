import { cleanMessage } from '../clean-text.ts';
import type { Ask, AskAnswer, AskDesk, AskEnd, AskListener, AskResult } from '../asks.ts';
import type { SessionInfo } from '../sessions.ts';
import { ESSENCE_MAX, essenceOf, isQuestion, keyLabel, parseQuestions, questionText, toolName, type Question } from './ask-text.ts';
import type { ButtonGroup, Buttons, Key } from './buttons.ts';
import type { Body, Chat } from './chat.ts';
import type { Notices } from './notices.ts';
import type { BotPorts } from './ports.ts';
import type { InboxItem, TelegramData } from './store.ts';
import type { Topics } from './topics.ts';

const ENDS: Record<AskEnd, string> = { terminal: 'Отвечено в Cyborg', keys: 'Решается в окне Cyborg', released: 'Ответь в окне Cyborg', gone: 'Сессия завершилась' };
const LATE = 'Не принято: решено в Cyborg раньше';
const UNCONFIRMED = 'Не подтверждено, проверь окно';
const HIDDEN = 'Содержимое выключено в «Настройки → Telegram»: реши в окне Cyborg';

interface Open {
  ask: Ask;
  info: SessionInfo;
  questions: Question[] | null;
  /** Номер текущего вопроса. */
  step: number;
  answers: Record<string, string>;
  marked: Set<number>;
  group: ButtonGroup;
  /** Сообщение с текущими кнопками и его текст. */
  message?: number;
  body: Body;
  /** Второе сообщение с кнопками - под сутью, показанной целиком. */
  below?: number;
  /** Часы Telegram, с которых текст в теме - ответ на текущий вопрос. */
  shownAt?: number;
  showing: boolean;
  whole: boolean;
  /** Ответ отдан, исход неизвестен. */
  sent: boolean;
  /** Исход запроса. */
  end?: string;
}

/** Вопросы и разрешения сессий кнопками: каждому запросу своё сообщение, решает первый - терминал или Telegram. */
export class Asks implements AskListener {
  private readonly current = new Map<string, Open>();
  /** Когда был открыт последний закрытый вопрос вкладки: текст, написанный тогда, обычным сообщением сам не уходит. */
  private readonly past = new Map<number, { from: number; to: number }>();
  private stopped = false;

  constructor(
    private readonly chat: Chat,
    private readonly topics: Topics,
    private readonly notices: Notices,
    private readonly buttons: Buttons,
    private readonly ports: BotPorts,
    private readonly data: TelegramData,
    private readonly save: () => void,
    private readonly isHidden: () => boolean,
  ) {
    notices.covered = (session) => [...this.current.values()].some((o) => o.ask.session === session);
  }

  private get desk(): Pick<AskDesk, 'listen' | 'answer' | 'release'> {
    return this.ports.asks;
  }

  start(): void {
    for (const message of this.data.asks) this.chat.dropButtons(message);
    this.data.asks = [];
    this.save();
    this.desk.listen(this);
  }

  windowOnly(session: number, label: string): void {
    this.notices.label(session, label);
  }

  open(ask: Ask): boolean {
    const info = this.ports.sessions.info(ask.session);
    const questions = isQuestion(ask) ? parseQuestions(ask) : null;
    if (!info || this.isHidden() || (isQuestion(ask) && !questions)) return false;
    const open: Open = { ask, info, questions, step: 0, answers: {}, marked: new Set(), group: this.buttons.group(), body: {}, showing: false, whole: false, sent: false };
    this.current.set(ask.id, open);
    this.notices.ask(ask.id, info, () => !open.end, () => this.show(open));
    return true;
  }

  closed(ask: Ask, end: AskEnd): void {
    const open = this.current.get(ask.id);
    if (open) this.finish(open, ENDS[end]);
  }

  private async show(open: Open): Promise<void> {
    if (this.isHidden()) return this.toWindow(open);
    const posted = await this.chat.sender
      .send(
        () => {
          const rows = this.rows(open);
          open.body = this.bodyOf(open);
          return this.topics.post(open.info, open.body, { rows });
        },
        { valid: () => !open.end && !this.notices.muted && !this.isHidden() },
      )
      .catch(() => undefined);
    if (!posted) return void (open.end || this.stopped || this.notices.muted || this.toWindow(open));
    open.message = posted.message;
    this.remember(posted.message);
    if (open.end) this.retire(open);
    else open.shownAt = this.chat.api.now();
  }

  /** Показать запрос нельзя: хук отпускается, бот только зовёт в окно. */
  private toWindow(open: Open): void {
    this.desk.release(open.ask.id);
    this.current.delete(open.ask.id);
    open.end = ENDS.released;
    this.notices.waiting(open.ask.session, open.questions ? 'Задаёт вопрос' : 'Просит разрешение');
  }

  private bodyOf(open: Open): Body {
    const who = open.ask.agent ? ' (субагент)' : '';
    if (open.questions) {
      const q = open.questions[open.step];
      const count = open.questions.length > 1 ? ` ${open.step + 1} из ${open.questions.length}` : '';
      const how = q.multi ? 'Отметь варианты и нажми «Готово» либо напиши свой ответ' : 'Нажми вариант либо напиши свой ответ';
      return { note: `Вопрос${count}${who}${q.header ? `: ${q.header}` : ''}`, plain: `${questionText(q)}\n\n${how}` };
    }
    const essence = essenceOf(open.ask, ESSENCE_MAX);
    return {
      note: `Просит разрешение${who}: ${toolName(open.ask.tool)}`,
      exact: true,
      markdown: essence.cut ? `${essence.text}\n**Показано не всё: «Разрешить» появится после показа целиком**` : essence.text,
    };
  }

  private rows(open: Open): Key[][] {
    open.group.close();
    if (open.questions) return this.optionRows(open, open.questions[open.step]);
    const allow = (): Key => open.group.add('Разрешить', () => void this.decide(open, 'allow'));
    const deny = open.group.add('Отклонить', () => void this.decide(open, 'deny'));
    if (open.whole || !essenceOf(open.ask, ESSENCE_MAX).cut) return [[allow(), deny]];
    return [[open.group.add('Показать полностью', ({ thread }) => this.showWhole(open, thread), true), deny]];
  }

  private async showWhole(open: Open, thread: number | undefined): Promise<string | undefined> {
    if (open.whole || open.showing) return undefined;
    if (this.isHidden()) return HIDDEN;
    open.showing = true;
    try {
      await this.chat.full(thread, essenceOf(open.ask).text, `CC${open.ask.session}.md`, () => !this.isHidden());
    } catch {
      return 'Целиком не показать: реши в окне Cyborg';
    } finally {
      open.showing = false;
    }
    if (open.end || open.sent) return undefined;
    open.whole = true;
    const rows = this.rows(open);
    this.edit(open, { ...open.body, markdown: essenceOf(open.ask, ESSENCE_MAX).text }, rows);
    open.below = await this.chat.say(thread, { note: 'Показано целиком. Разрешить?' }, { rows });
    if (open.below !== undefined) this.remember(open.below);
    if (open.end) this.retire(open);
    return undefined;
  }

  private optionRows(open: Open, q: Question): Key[][] {
    if (!q.multi) return q.options.map((o) => [open.group.add(keyLabel(o.label), () => void this.answer(open, o.label))]);
    const toggle = (i: number) => (): void => {
      if (!open.marked.delete(i)) open.marked.add(i);
      this.edit(open, open.body, this.rows(open));
    };
    const ready = (): string | undefined => {
      if (!open.marked.size) return 'Отметь хотя бы один вариант';
      void this.answer(open, this.markedOf(open).join(', '));
      return undefined;
    };
    return [...q.options.map((o, i) => [open.group.add(`${open.marked.has(i) ? '☑' : '☐'} ${keyLabel(o.label)}`, toggle(i))]), [open.group.add('Готово', ready, true)]];
  }

  private markedOf(open: Open): string[] {
    return (open.questions?.[open.step].options ?? []).filter((_, i) => open.marked.has(i)).map((o) => o.label);
  }

  /** Ответ на текущий вопрос; в сессию уходят все вместе. */
  private async answer(open: Open, answer: string): Promise<AskResult | 'next'> {
    if (!open.questions || open.sent || open.end) return 'late';
    open.answers[open.questions[open.step].question] = answer;
    open.group.close();
    if (open.step + 1 === open.questions.length) return this.settle(open, { kind: 'answers', answers: open.answers }, `Отвечено: ${answer}`);
    this.edit(open, { note: open.body.note, plain: `${open.questions[open.step].question}\n\nОтвет: ${answer}` });
    open.step++;
    open.marked.clear();
    open.message = undefined;
    open.shownAt = undefined;
    void this.show(open);
    return 'next';
  }

  private decide(open: Open, kind: 'allow' | 'deny'): Promise<AskResult> {
    return this.settle(open, { kind }, kind === 'allow' ? 'Разрешено' : 'Отклонено');
  }

  private async settle(open: Open, answer: AskAnswer, done: string): Promise<AskResult> {
    if (open.sent || open.end) return 'late';
    open.sent = true;
    const result = await this.desk.answer(open.ask.id, answer);
    this.finish(open, result === 'accepted' ? done : result === 'late' ? LATE : UNCONFIRMED);
    return result;
  }

  private finish(open: Open, end: string): void {
    if (open.end) return;
    open.end = end;
    open.group.close();
    this.current.delete(open.ask.id);
    if (open.questions && open.shownAt !== undefined) this.past.set(open.ask.session, { from: open.shownAt, to: this.chat.api.now() });
    this.retire(open);
  }

  /** Исход - в сообщениях запроса, кнопки убраны. */
  private retire(open: Open): void {
    const note = open.end ?? '';
    if (this.stopped) {
      // Очередь отправки выключенного бота уже стоит.
      for (const message of [open.message, open.below]) if (message !== undefined) void this.chat.edit(message, { note }).catch(() => undefined);
      return;
    }
    this.edit(open, { ...open.body, note: `${note}\n${open.body.note ?? ''}` });
    const { below } = open;
    if (below !== undefined) void this.chat.sender.send(() => this.chat.edit(below, { note })).then(() => this.forget(below), () => undefined);
  }

  private edit(open: Open, body: Body, rows: Key[][] = []): void {
    const { message } = open;
    if (message === undefined) return;
    void this.chat.sender.send(() => this.chat.edit(message, body, rows), { key: `ask:${message}` }).then(() => rows.length || this.forget(message), () => undefined);
  }

  private remember(message: number): void {
    this.data.asks.push(message);
    this.save();
  }

  private forget(message: number): void {
    if (this.stopped) return;
    this.data.asks = this.data.asks.filter((m) => m !== message);
    this.save();
  }

  /** Текст в теме - свой ответ на открытый вопрос, обещание несёт исход (null - вопрос закрылся раньше); null - вопроса нет либо текст написан до него. */
  take(session: number, item: InboxItem): Promise<string | null> | null {
    const open = [...this.current.values()].find((o) => o.ask.session === session && o.questions && !o.sent && o.shownAt !== undefined);
    const text = cleanMessage(item.text);
    if (!open || !text || item.date * 1000 + 999 < (open.shownAt as number)) return null;
    return this.answer(open, [...this.markedOf(open), text].join(', ')).then((result) => {
      if (result === 'late') return null;
      return result === 'next' ? 'Принято как ответ на вопрос' : result === 'accepted' ? 'Отвечено' : UNCONFIRMED;
    });
  }

  /** Текст написан, пока был открыт уже закрытый вопрос. */
  missed(session: number, item: InboxItem): boolean {
    const past = this.past.get(session);
    return !!past && item.date * 1000 + 999 >= past.from && item.date * 1000 <= past.to;
  }

  stop(): void {
    this.stopped = true;
    this.desk.listen(null);
  }
}
