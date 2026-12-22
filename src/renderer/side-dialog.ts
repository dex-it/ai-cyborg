import { el } from './dom';
import { clickedLink, renderMarkdown } from './markdown';
import type { MdLink } from './md-links';
import { readPref, writePref } from './prefs';
import { fitBox, parseBox, SIDE_BOX_KEY, type Box } from './side-geometry';
import { DEFAULT_SIDE_QUESTION, sideFailure, sidePrompt, sideStartAction, sideUsageLine, type SideAnswer, type SideTurn } from '../shared/side-question';

export interface SideHost {
  ask(prompt: string, id: string): Promise<SideAnswer>;
  /** Снять заданный вопрос: из очереди он уходит, идущий форк прерывается. */
  cancel(id: string): void;
  open(link: MdLink): void;
  /** Корень для относительных ссылок в ответе. */
  root: string;
  focusTerminal(): void;
}

/** Переписка об одном фрагменте: форк видит только её. */
interface Conversation {
  fragment: string;
  history: SideTurn[];
  el: HTMLElement;
}

interface Turn {
  conv: Conversation;
  question: string;
  el: HTMLElement;
  answerEl: HTMLElement;
  id?: string;
  tick?: ReturnType<typeof setInterval>;
  done: boolean;
}

interface Size {
  width: number;
  height: number;
}

/** Окно вопроса по выделенному в терминале: переписки по фрагментам, вопросы форку сессии по одному в очередь. */
export class SideDialog {
  readonly el = el('div', 'side-dialog');
  private readonly thread = el('div', 'side-thread');
  private readonly input = document.createElement('textarea');
  private readonly conversations: Conversation[] = [];
  private queue: Turn[] = [];
  private active: Turn | null = null;
  // Размер, который окно задало себе само: изменение сверх него - угол окна потянул человек.
  private known: Size | null = null;

  constructor(
    parent: HTMLElement,
    private readonly host: SideHost,
  ) {
    this.el.setAttribute('role', 'dialog');
    this.el.setAttribute('aria-label', 'Вопрос по сессии');
    this.el.hidden = true;
    const header = el('div', 'side-header');
    const close = el('button', 'side-close', '×') as HTMLButtonElement;
    close.type = 'button';
    close.title = 'Закрыть (Esc)';
    close.addEventListener('click', () => this.close());
    header.append(el('span', 'side-title', 'Вопрос по сессии'), close);
    header.addEventListener('pointerdown', (event) => this.drag(event, header));
    // Угол окна (CSS resize) пишет размер в style; ужатие вёрсткой (max-width, скрытая панель) style не меняет и не сохраняется.
    new ResizeObserver(() => {
      const size = this.inlineSize();
      if (this.el.hidden || !size || (this.known && size.width === this.known.width && size.height === this.known.height)) return;
      this.known = size;
      this.save('corner');
    }).observe(this.el);
    this.input.className = 'side-input';
    this.input.rows = 2;
    this.input.placeholder = 'Уточнить… Enter - спросить, Shift+Enter - новая строка';
    this.input.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter' || event.shiftKey || event.isComposing) return;
      event.preventDefault();
      const question = this.input.value.trim();
      const conv = this.conversations.at(-1);
      if (!question || !conv) return;
      this.input.value = '';
      this.ask(conv, question);
    });
    this.el.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      this.close();
    });
    this.thread.addEventListener('click', (event) => {
      const link = clickedLink(event, this.host.root + '/.', this.host.root);
      if (!link) return;
      event.preventDefault();
      if (link.kind !== 'none' && link.kind !== 'anchor') this.host.open(link);
    });
    // Ответы приходят сами: диктор читает новое в ленте, ожидающий ответ помечен aria-busy.
    this.thread.setAttribute('role', 'log');
    this.thread.setAttribute('aria-live', 'polite');
    this.el.append(header, this.thread, this.input);
    parent.append(this.el);
  }

  get isOpen(): boolean {
    return !this.el.hidden;
  }

  /** Тот же фрагмент - вернуться к его переписке; другой - новая переписка под прежними, они остаются. */
  start(fragment: string): void {
    this.show();
    const last = this.conversations.at(-1);
    const waiting = (c: Conversation): boolean => this.active?.conv === c || this.queue.some((t) => t.conv === c);
    const action = sideStartAction(last && { fragment: last.fragment, asked: last.history.length > 0 || waiting(last) }, fragment);
    if (action === 'focus' && last) {
      last.el.scrollIntoView({ block: 'nearest' });
      return;
    }
    const conv = action === 'ask' && last ? last : this.conversation(fragment.trim());
    this.ask(conv, DEFAULT_SIDE_QUESTION);
  }

  /** Повторное выделение фрагмента последней переписки - вернуться к ней; false - переписки с ним нет. */
  resume(fragment: string): boolean {
    if (this.conversations.at(-1)?.fragment !== fragment.trim()) return false;
    this.start(fragment);
    return true;
  }

  /** Строка от окна вместо вопроса: почему спрашивать не о чем. */
  notice(text: string): void {
    this.show();
    const line = el('div', 'side-notice', text);
    this.thread.append(line);
    line.scrollIntoView({ block: 'nearest' });
  }

  /** Закрытие снимает вопросы без ответа: форк на них не тратится. */
  close(): void {
    for (const turn of [...(this.active ? [this.active] : []), ...this.queue]) this.drop(turn);
    this.active = null;
    this.queue = [];
    this.el.hidden = true;
    this.host.focusTerminal();
  }

  private show(): void {
    if (this.el.hidden) {
      this.el.hidden = false;
      this.place();
    }
    this.input.focus();
  }

  private conversation(fragment: string): Conversation {
    const conv: Conversation = { fragment, history: [], el: el('div', 'side-conv') };
    conv.el.append(el('pre', 'side-fragment', fragment));
    this.thread.append(conv.el);
    this.conversations.push(conv);
    return conv;
  }

  /** Сохранённое место, вписанное в панель этого терминала; размер - выбранный человеком, панель ужимает его только на экране. */
  private place(): void {
    const area = this.el.parentElement?.getBoundingClientRect();
    const saved = parseBox(readPref(SIDE_BOX_KEY));
    if (!area || !saved || area.width === 0) return;
    const fitted = fitBox(saved, area.width, area.height);
    this.known = { width: Math.round(saved.width), height: Math.round(saved.height) };
    Object.assign(this.el.style, { left: `${fitted.left}px`, top: `${fitted.top}px`, right: 'auto', width: `${saved.width}px`, height: `${saved.height}px` });
  }

  private inlineSize(): Size | null {
    const width = parseFloat(this.el.style.width);
    const height = parseFloat(this.el.style.height);
    return Number.isFinite(width) && Number.isFinite(height) ? { width: Math.round(width), height: Math.round(height) } : null;
  }

  private offset(): { left: number; top: number } {
    const a = this.el.parentElement?.getBoundingClientRect();
    const r = this.el.getBoundingClientRect();
    return { left: r.left - (a?.left ?? 0), top: r.top - (a?.top ?? 0) };
  }

  /** corner - человек потянул угол: размер его; move - перетаскивание: размер прежний сохранённый (место одно на все сессии). */
  private save(by: 'corner' | 'move'): void {
    const area = this.el.parentElement?.getBoundingClientRect();
    if (!area || area.width === 0) return;
    const prior = parseBox(readPref(SIDE_BOX_KEY));
    const r = this.el.getBoundingClientRect();
    const mine = this.inlineSize();
    const kept = prior ? { width: prior.width, height: prior.height } : null;
    const size = (by === 'corner' ? (mine ?? kept) : (kept ?? mine)) ?? { width: r.width, height: r.height };
    const box: Box = { ...this.offset(), ...size };
    writePref(SIDE_BOX_KEY, JSON.stringify(box));
  }

  private drag(event: PointerEvent, header: HTMLElement): void {
    if (event.button !== 0 || (event.target as HTMLElement).closest('button')) return;
    const area = this.el.parentElement?.getBoundingClientRect();
    if (!area) return;
    event.preventDefault();
    const r = this.el.getBoundingClientRect();
    const start = { ...this.offset(), width: r.width, height: r.height };
    const from = { x: event.clientX, y: event.clientY };
    header.setPointerCapture(event.pointerId);
    const move = (e: PointerEvent): void => {
      const box = fitBox({ ...start, left: start.left + e.clientX - from.x, top: start.top + e.clientY - from.y }, area.width, area.height);
      Object.assign(this.el.style, { left: `${box.left}px`, top: `${box.top}px`, right: 'auto' });
    };
    const up = (): void => {
      header.removeEventListener('pointermove', move);
      header.removeEventListener('pointerup', up);
      header.removeEventListener('pointercancel', up);
      this.save('move');
    };
    header.addEventListener('pointermove', move);
    header.addEventListener('pointerup', up);
    header.addEventListener('pointercancel', up);
  }

  /** Вопрос встаёт в очередь сразу видимым; форк получает его, когда ответит на прежний, вместе с этим ответом. */
  private ask(conv: Conversation, question: string): void {
    const turnEl = el('div', 'side-turn');
    const answerEl = el('div', 'side-answer pending', 'Ждёт ответа на прошлый вопрос…');
    answerEl.setAttribute('aria-busy', 'true');
    turnEl.append(el('div', 'side-question', question), el('div', 'side-who', 'Claude'), answerEl);
    conv.el.append(turnEl);
    turnEl.scrollIntoView({ block: 'nearest' });
    this.queue.push({ conv, question, el: turnEl, answerEl, done: false });
    void this.pump();
  }

  private async pump(): Promise<void> {
    if (this.active) return;
    const turn = this.queue.shift();
    if (!turn) return;
    this.active = turn;
    turn.id = crypto.randomUUID();
    const { answerEl } = turn;
    answerEl.textContent = 'Думаю…';
    const started = performance.now();
    turn.tick = setInterval(() => (answerEl.textContent = `Думаю… ${Math.round((performance.now() - started) / 1000)} с`), 1000);
    let answer: SideAnswer;
    try {
      answer = await this.host.ask(sidePrompt(turn.conv.fragment, turn.conv.history, turn.question), turn.id);
    } catch (error) {
      answer = { ok: false, reason: error instanceof Error ? error.message : String(error) };
    } finally {
      clearInterval(turn.tick);
    }
    if (turn.done) return;
    turn.done = true;
    this.active = null;
    try {
      this.render(turn, answer);
    } finally {
      void this.pump();
    }
  }

  private render(turn: Turn, answer: SideAnswer): void {
    const { answerEl } = turn;
    answerEl.classList.remove('pending');
    answerEl.removeAttribute('aria-busy');
    if (answer.ok && answer.text) {
      turn.conv.history.push({ question: turn.question, answer: answer.text });
      answerEl.replaceChildren(renderMarkdown(answer.text, this.host.root + '/.', this.host.root));
    } else {
      answerEl.classList.add('failed');
      answerEl.textContent = sideFailure(answer);
    }
    const usage = sideUsageLine(answer);
    if (usage) turn.el.append(el('div', 'side-usage', usage));
    turn.el.scrollIntoView({ block: 'nearest' });
    if (this.el.contains(document.activeElement) || document.activeElement === document.body) this.input.focus();
  }

  private drop(turn: Turn): void {
    if (turn.done) return;
    turn.done = true;
    clearInterval(turn.tick);
    if (turn.id) this.host.cancel(turn.id);
    turn.answerEl.classList.remove('pending');
    turn.answerEl.removeAttribute('aria-busy');
    turn.answerEl.classList.add('failed');
    turn.answerEl.textContent = 'Снят: окно закрыли до ответа.';
  }
}
