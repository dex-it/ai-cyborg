import type { CyborgModel, CyborgPhase, CyborgView } from '../../shared/cyborg.ts';
import type { CyborgOutput } from '../../shared/cyborg-window.ts';
import { cleanMessage } from '../clean-text.ts';
import { HUMAN_QUEUE_TTL_MS, sameText, type HumanMessage, type HumanState } from '../human-message.ts';
import type { McpBackend } from '../mcp.ts';
import { waitingReason, type SessionEvent } from '../session-state.ts';
import { withoutSuggestions } from '../suggestions.ts';
import { CyborgActions, STATE_WORDS } from './actions.ts';
import { CYBORG_ID, cyborgLaunch, END_TOOL, isOwnTool } from './launch.ts';
import type { Asker, CyborgDeps, CyborgTopic, Origin, Turn } from './ports.ts';
import { CyborgStore, DEFAULTS, isModel } from './store.ts';
import { CYBORG_TOOLS } from './tools.ts';

export const SELF_PAUSE_MS = 60_000;
const GATHER_MS = 5000;
/** Порог ухода человека (3 минуты) и шаг опроса: случившееся за это время могло застать пустой стул. */
const HOLD_MS = 190_000;
const CRASH_WINDOW_MS = 60_000;
const START_HINT_MS = 15_000;
const END_WAIT_MS = 3000;
const BUFFER_MAX = 512 * 1024;
const EVENTS_MARK = '[События вкладок]';
const ERRAND_MARK = 'По поручению человека:';
const UNFINISHED = ['starting', 'working', 'asking'];
const PASTED = /\x1b\[200~[\s\S]*?\x1b\[201~/g;
const squash = (text: string): string => text.replace(/\s+/g, '');
const plain = (text: string): string => squash(cleanMessage(text));
const UNSENT_MAX = 10;
const STRAYS_MAX = 50;
const REMINDER = '/sessions и темы вкладок работают';
export const OFF_TEXT = 'сессия Cyborg выключена';
export const HIDDEN_TEXT = 'в «Настройки → Telegram» выбрано «Только причина», а ответы сессии Cyborg пересказывают ответы вкладок: пиши ей в окне «Сессия Cyborg»';

const forTopic = (origin?: Origin): boolean => origin?.by === 'topic' || (origin?.by === 'self' && origin.errand === 'topic');

interface Queued {
  text: string;
  message: HumanMessage;
  replyTo?: number;
  timer?: NodeJS.Timeout;
}

interface Handing {
  text: string;
  origin: Origin;
  message?: HumanMessage;
  events?: Map<number, TabEvent>;
}

interface TabEvent {
  what: string;
  at: number;
  /** Случившееся, а не состояние: к началу хода не устаревает. */
  fact?: boolean;
}

const FAILURES: Record<string, string> = {
  rate_limit: 'подписка упёрлась в лимит',
  billing_error: 'Anthropic отказал из-за оплаты',
  authentication_failed: 'Claude Code не вошёл в аккаунт',
  overloaded: 'серверы Anthropic перегружены',
  server_error: 'ошибка на стороне Anthropic',
};

/** Сессия Cyborg: запуск, очередь сообщений человека, ходы по событиям вкладок, пределы, карточки и журнал действий. */
export class CyborgService implements McpBackend {
  private store: CyborgStore | null = null;
  private phase: CyborgPhase = 'off';
  private detail: string | undefined;
  private stoppedAt = 0;
  /** Остановлена из-за набора инструментов: сама больше не запускается. */
  private barred = false;
  private starting: AbortController | null = null;
  private resumed = false;
  private booted = false;
  /** Процесс свой и нынешний: события гаснущего опаздывают. */
  private live = false;
  private expectedExit = false;
  private ended = false;
  private restartPending = false;
  private startHint: NodeJS.Timeout | undefined;
  private crashes: number[] = [];

  private queue: Queued[] = [];
  private handing: Handing | null = null;
  private late: Handing | null = null;
  /** Тексты Cyborg, приём которых запросом не подтверждён: любой мог остаться в строке ввода. */
  private strays: string[] = [];
  private turn: Turn | null = null;
  /** В окне нажат Enter, а запрос ещё не начался. */
  private entered = false;
  private events = new Map<number, TabEvent>();
  /** Вкладки, которым человек через сессию что-то поручил либо которых велел дождаться, и итога ещё не получил. */
  private errands = new Map<number, Asker>();
  private selfAt = -Infinity;
  private selfTimer: NodeJS.Timeout | undefined;

  private readonly actions: CyborgActions;
  /** Ответы человеку, пока бот у другого окна. */
  private unsent: string[] = [];
  private human: number | undefined;
  private buffer = '';
  private written = 0;
  private size = { cols: 120, rows: 40 };

  constructor(private readonly deps: CyborgDeps) {
    this.actions = new CyborgActions(deps, { store: () => this.store, changed: () => this.changed(), closing: (id) => this.dismiss(id), entrusted: (id, origin) => this.entrusted(id, origin) });
  }

  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  // --- Настройки и окно

  /** Открыт другой воркспейс: его сессия и журнал - свои. */
  reload(): void {
    this.stop();
    const workspace = this.deps.workspace();
    this.store = workspace ? new CyborgStore(this.deps.root, workspace.file) : null;
    this.forget();
    this.unsent = [];
    this.crashes = [];
    this.barred = false;
    this.setPhase(this.store?.state.enabled ? 'idle' : 'off');
  }

  get enabled(): boolean {
    return !!this.store?.state.enabled;
  }

  view(): CyborgView {
    return {
      workspace: this.deps.workspace()?.name ?? null,
      enabled: this.enabled,
      model: this.store?.state.model ?? DEFAULTS.model,
      phase: this.phase,
      ...(this.detail ? { detail: this.detail } : {}),
      ...(this.actions.project ? { project: this.actions.project.name } : {}),
      actions: this.store?.actions ?? [],
      cards: this.actions.views,
    };
  }

  private changed(): void {
    this.deps.onView(this.view());
    this.deps.topic()?.typing(this.busyForTopic());
  }

  private busyForTopic(): boolean {
    if (this.phase === 'stopped' || this.phase === 'off' || this.phase === 'asking') return false;
    return this.queue.length > 0 || forTopic(this.handing?.origin) || forTopic(this.turn?.origin);
  }

  private setPhase(phase: CyborgPhase, detail?: string): void {
    this.phase = phase;
    this.detail = detail;
    this.changed();
  }

  setEnabled(on: boolean): void {
    if (!this.store) throw new Error('Сначала открой воркспейс');
    if (on === this.store.state.enabled) return;
    this.store.update({ enabled: on });
    this.stop();
    this.forget();
    this.crashes = [];
    this.barred = false;
    this.setPhase(on ? 'idle' : 'off');
    if (on) this.ensure();
  }

  setModel(model: unknown): void {
    if (!this.store || !isModel(model)) throw new Error('Такой модели нет');
    if (model === this.store.state.model) return;
    this.store.update({ model: model as CyborgModel });
    if (this.turn || this.handing) this.restartPending = true;
    else if (this.enabled) this.relaunch();
    this.changed();
  }

  /** Новый разговор по слову человека; вкладки не трогает. */
  restart(): void {
    if (!this.store?.state.enabled) return;
    if (forTopic(this.turn?.origin) || forTopic(this.handing?.origin)) this.actions.say('Разговор сессии Cyborg начат заново: ответа на прежнее сообщение не будет');
    this.store.update({ sid: null });
    this.forget();
    this.actions.newSay();
    this.relaunch();
  }

  /** Окно открыто: сессия запускается. */
  opened(): CyborgOutput {
    if (this.phase === 'stopped' && !this.barred) this.setPhase('idle');
    this.ensure();
    return { data: this.buffer, end: this.written };
  }

  private output(data: string): void {
    this.buffer = (this.buffer + data).slice(-BUFFER_MAX);
    this.written += data.length;
    this.deps.onData({ data, end: this.written });
  }

  write(data: unknown): void {
    // Перевод строки внутри вставки - не Enter.
    if (typeof data === 'string' && data.replace(PASTED, '').includes('\r')) this.entered = true;
    this.deps.process.write(CYBORG_ID, data);
  }

  resize(cols: unknown, rows: unknown): void {
    if (Number.isInteger(cols) && Number.isInteger(rows)) this.size = { cols: cols as number, rows: rows as number };
    this.deps.process.resize(CYBORG_ID, cols, rows);
  }

  private forget(): void {
    this.actions.dropCards();
    this.events.clear();
    this.errands.clear();
    clearTimeout(this.selfTimer);
    this.selfTimer = undefined;
  }

  // --- Процесс

  private relaunch(): void {
    this.crashes = [];
    this.barred = false;
    this.stop();
    this.setPhase('idle');
    this.ensure();
  }

  private stop(): void {
    this.starting?.abort();
    this.starting = null;
    clearTimeout(this.startHint);
    this.endTurn();
    this.handing = null;
    this.late = null;
    this.strays = [];
    this.entered = false;
    this.ended = false;
    this.live = false;
    const info = this.deps.process.info(CYBORG_ID);
    if (info && info.state !== 'exited') {
      this.expectedExit = true;
      this.deps.process.kill(CYBORG_ID);
    }
    this.refuseQueue(this.enabled ? 'сессия Cyborg перезапущена' : OFF_TEXT);
  }

  /** Выход приложения либо смена воркспейса. */
  close(): void {
    this.stop();
    this.forget();
    this.store = null;
  }

  private halt(reason: string, barred = false): void {
    this.stop();
    this.stoppedAt = this.now();
    this.barred = barred;
    this.setPhase('stopped', reason);
    this.actions.say(`Сессия Cyborg остановлена: ${reason}. ${REMINDER}`);
  }

  private refuseQueue(reason: string): void {
    const waiting = this.queue;
    this.queue = [];
    for (const item of waiting) {
      clearTimeout(item.timer);
      item.message.onState({ kind: 'failed', reason: `${reason}. ${REMINDER}` });
    }
  }

  private ensure(): void {
    if (!this.store?.state.enabled || this.starting || this.phase !== 'idle') return;
    const abort = new AbortController();
    this.starting = abort;
    void this.start(abort).catch((error) => {
      if (!abort.signal.aborted) this.halt((error as Error).message);
    });
  }

  private async start(abort: AbortController): Promise<void> {
    const { store } = this;
    if (!store) return;
    this.setPhase('checking');
    // Прежний процесс ещё выходит: номер у них один.
    await this.deps.process.terminate(CYBORG_ID);
    if (abort.signal.aborted) return;
    const { model, sid } = store.state;
    this.restartPending = false;
    const spec = cyborgLaunch(this.deps.root, store.cwd, model, sid);
    const problem = await this.deps.check({ ...spec, args: cyborgLaunch(this.deps.root, store.cwd, model, null).args }, abort.signal);
    if (abort.signal.aborted) return;
    if (problem) return this.halt(problem);
    this.resumed = sid !== null;
    this.booted = false;
    this.expectedExit = false;
    this.buffer = '';
    this.output('\x1bc');
    this.live = true;
    this.deps.process.launch(CYBORG_ID, spec);
    this.deps.process.resize(CYBORG_ID, this.size.cols, this.size.rows);
    this.setPhase('starting');
    this.startHint = setTimeout(() => {
      if (this.phase !== 'starting') return;
      this.setPhase('starting', 'ответь на вопрос Claude Code в терминале окна «Сессия Cyborg»');
      this.actions.say('Сессия Cyborg ждёт ответа в своём окне: Claude Code спрашивает о доверии к её каталогу или о входе. Это нужно один раз');
    }, START_HINT_MS);
    this.startHint.unref?.();
  }

  /** События собственного SessionManager. */
  processEvent(channel: string, payload: unknown): void {
    if (channel === 'session:data') {
      const { data } = payload as { data: string };
      this.output(data);
    } else if (channel === 'session:exit') this.exited((payload as { exitCode: number }).exitCode);
    else if (channel === 'session:activity' && (payload as { event?: string }).event === 'Interrupted' && this.live) {
      if (forTopic(this.turn?.origin)) this.actions.say('Ход прерван в окне «Сессия Cyborg»');
      this.turnOver();
    }
  }

  private exited(code: number): void {
    clearTimeout(this.startHint);
    if (this.expectedExit) {
      this.expectedExit = false;
      return;
    }
    this.live = false;
    const interrupted = forTopic(this.turn?.origin);
    const neverBooted = !this.booted && this.resumed;
    this.starting = null;
    this.handing = null;
    this.late = null;
    this.strays = [];
    this.entered = false;
    this.endTurn();
    if (neverBooted && this.store) {
      this.store.update({ sid: null });
      this.actions.say('Прежний разговор сессии Cyborg продолжить не удалось: начат новый');
      this.setPhase('idle');
      return this.ensure();
    }
    const now = this.now();
    this.crashes = [...this.crashes.filter((at) => now - at < CRASH_WINDOW_MS), now];
    if (this.crashes.length > 1) {
      this.crashes = [];
      return this.halt(`процесс дважды завершился за минуту, код ${code}`);
    }
    this.setPhase('idle', `процесс завершился, код ${code}`);
    if (interrupted) this.actions.say(`Сессия Cyborg завершилась, код ${code}, ответа не будет. Следующее сообщение запустит её снова. ${REMINDER}`);
    if (this.queue.length) this.ensure();
  }

  /** Событие хука сессии Cyborg. */
  hook(event: SessionEvent): void {
    if (!this.live) return;
    const name = event.hook_event_name;
    if (name === 'SessionStart') this.ready(event);
    else if (name === 'UserPromptSubmit') this.submitted(event);
    else if (name === 'PreToolUse') this.calling(event.tool_name ?? '');
    else if (name === 'Stop') this.answered(event);
    else if (name === 'StopFailure') this.failed(event);
    else if (name === 'Notification' && waitingReason(event)) {
      this.setPhase('asking', waitingReason(event)?.toLowerCase());
      if (forTopic(this.turn?.origin)) this.actions.say(`Сессия Cyborg: ${this.detail}. ${REMINDER}`);
      this.refuseQueue(`сессия Cyborg: ${this.detail}`);
    }
    if (name !== 'SessionStart' && name !== 'Notification') this.follow();
  }

  /** Состояние по процессу: вопрос Claude Code снимает следующее событие. */
  private follow(): void {
    const state = this.deps.process.info(CYBORG_ID)?.state;
    if ((state === 'working' || state === 'waiting') && ['waiting', 'working', 'asking'].includes(this.phase) && this.phase !== state) this.setPhase(state);
  }

  private ready(event: SessionEvent): void {
    clearTimeout(this.startHint);
    this.starting = null;
    this.booted = true;
    if (event.session_id && event.session_id !== this.store?.state.sid) this.store?.update({ sid: event.session_id });
    this.setPhase('waiting');
    setImmediate(() => this.pump());
  }

  private calling(tool: string): void {
    if (tool === END_TOOL) {
      this.ended = true;
      const timer = setTimeout(() => this.ended && this.turnOver(), END_WAIT_MS);
      timer.unref?.();
    } else if (!isOwnTool(tool)) this.halt(`Claude Code дал ей инструмент ${tool}: набор изменился, работать так нельзя`, true);
  }

  // --- Ход

  private submitted(event: SessionEvent): void {
    const sent = typeof event.prompt === 'string' ? squash(event.prompt) : null;
    const typed = this.entered && !this.handing && sent !== null && !this.strays.some((text) => sent.includes(text));
    const origin = this.originOf(event.prompt);
    const pending = [this.handing, this.late].map((handing) => handing && plain(handing.text));
    this.strays = this.strays.filter((text) => !sent?.includes(text) || pending.includes(text));
    if (origin.by !== 'self') this.actions.newSay();
    // Второй запрос посреди хода источника и предела хода не меняет.
    if (!this.turn && origin.by === 'self') for (const id of origin.done ?? []) this.errands.delete(id);
    this.turn ??= { origin, actions: 0, typed: true };
    this.turn.typed = this.turn.typed === true && typed && origin.by === 'window';
    if (origin.by === 'window') this.entered = false;
    this.changed();
  }

  private originOf(prompt: unknown): Origin {
    for (const handing of [this.handing, this.late]) {
      if (!handing || !sameText(prompt, handing.text, handing.message?.force)) continue;
      if (handing === this.handing) this.handing = null;
      this.late = null;
      return handing.origin;
    }
    // Опоздавшее событие вкладок не должно сойти за слово человека.
    return typeof prompt === 'string' && prompt.trimStart().startsWith(EVENTS_MARK) ? { by: 'self', tabs: [] } : { by: 'window' };
  }

  private answered(event: SessionEvent): void {
    this.meet(this.deps.topic());
    const { turn } = this;
    const answer = withoutSuggestions(event.last_assistant_message ?? '').trim();
    if (turn && answer) {
      const asks = /\?[\s*_)»"]*$/.test(answer);
      const shown = forTopic(turn.origin) || (turn.origin.by === 'self' && (turn.actions > 0 || asks));
      const topic = this.deps.topic();
      if (!topic && forTopic(turn.origin)) this.unsent = [...this.unsent, answer].slice(-UNSENT_MAX);
      if (shown && topic && !topic.reasonOnly()) topic.answer(answer, { silent: !forTopic(turn.origin) && this.deps.away() === false });
      else if (shown && topic && asks) {
        topic.note('Сессия Cyborg спрашивает: вопрос в её окне', { silent: this.deps.away() === false });
        this.actions.desktop('Сессия Cyborg спрашивает', 'Вопрос в её окне');
      } else if (shown && !topic && turn.origin.by === 'self' && asks) this.actions.desktop('Сессия Cyborg спрашивает', answer);
    }
    this.turnOver();
  }

  /** Бота привязали к другому: спрошенное прежним человеком новому не уходит. */
  private meet(topic: CyborgTopic | null): void {
    if (!topic || topic.human === this.human) return;
    if (this.human !== undefined) {
      this.unsent = [];
      for (const item of this.queue) clearTimeout(item.timer);
      this.queue = [];
      for (const [id, asker] of this.errands) if (asker === 'topic') this.errands.set(id, 'window');
      for (const work of [this.turn, this.handing, this.late]) if (work && forTopic(work.origin)) work.origin = { by: 'window' };
    }
    this.human = topic.human;
  }

  /** Бот снова у этого окна: человек получает ответы, которых ждал. */
  topicBack(): void {
    const topic = this.deps.topic();
    this.meet(topic);
    if (!topic || !this.unsent.length) return;
    topic.note('Ответ сессии Cyborg, пока бота у этого воркспейса не было', { silent: true });
    if (!topic.reasonOnly()) for (const answer of this.unsent) topic.answer(answer);
    this.unsent = [];
  }

  private failed(event: SessionEvent): void {
    const code = typeof event.error === 'string' ? event.error : '';
    const reason = FAILURES[code] ?? (code ? `ошибка Claude Code: ${code.slice(0, 200)}` : 'ошибка Claude Code');
    if (forTopic(this.turn?.origin)) this.actions.say(`Сессия Cyborg не ответила: ${reason}. ${REMINDER}`);
    this.turnOver();
    this.detail = reason;
    this.changed();
  }

  private endTurn(): void {
    this.turn = null;
  }

  private turnOver(): void {
    this.endTurn();
    // Подтверждённый текст, своего хода не начавший, ушёл внутрь прошедшего.
    this.handing = null;
    if (this.ended) {
      this.ended = false;
      this.store?.update({ sid: null });
      this.actions.say('Сессия Cyborg завершила разговор: следующее сообщение начнёт новый');
      return this.again(() => {
        this.stop();
        this.setPhase('idle');
      });
    }
    if (this.restartPending) return this.again(() => this.relaunch());
    this.follow();
    this.changed();
    setImmediate(() => this.pump());
  }

  /** Процесс сменяется сам: ждущие сообщения получит новый. */
  private again(renew: () => void): void {
    const waiting = this.queue;
    this.queue = [];
    renew();
    this.queue = waiting;
    if (waiting.length) this.ensure();
    this.changed();
  }

  /** Сообщение из общей темы: по одному на ход, в порядке прихода. */
  sayHuman(text: string, message: HumanMessage, replyTo?: number): void {
    this.meet(this.deps.topic());
    const problem = this.problem();
    if (problem) return message.onState({ kind: 'failed', reason: problem });
    const item: Queued = { text, message, replyTo };
    item.timer = setTimeout(() => {
      if (this.recall(message)) message.onState({ kind: 'ask', reason: 'сообщение ждало в очереди больше 30 минут' });
    }, HUMAN_QUEUE_TTL_MS);
    item.timer.unref?.();
    if (this.turn || this.handing || this.queue.length) message.onState({ kind: 'queued' });
    this.queue.push(item);
    if (this.phase === 'stopped') this.setPhase('idle');
    this.ensure();
    this.changed();
    this.pump();
  }

  /** Почему писать сессии Cyborg сейчас нельзя; null - можно. */
  problem(): string | null {
    if (!this.enabled) return OFF_TEXT;
    if (this.deps.topic()?.reasonOnly()) return HIDDEN_TEXT;
    if (this.phase === 'asking') return `сессия Cyborg: ${this.detail}. ${REMINDER}`;
    if (this.phase === 'stopped' && (this.barred || this.now() - this.stoppedAt < CRASH_WINDOW_MS)) return `сессия Cyborg остановлена: ${this.detail}. ${REMINDER}`;
    return null;
  }

  recall(message: HumanMessage): boolean {
    const at = this.queue.findIndex((item) => item.message === message);
    if (at < 0) return false;
    clearTimeout(this.queue[at].timer);
    this.queue.splice(at, 1);
    this.changed();
    return true;
  }

  private pump(): void {
    if (this.phase !== 'waiting' || this.turn || this.handing || this.deps.process.info(CYBORG_ID)?.state !== 'waiting') return;
    const next = this.queue.shift();
    if (!next) return this.planSelf();
    clearTimeout(next.timer);
    this.hand({ text: next.text, origin: { by: 'topic', replyTo: next.replyTo }, message: next.message });
  }

  private hand(handing: Handing): void {
    this.handing = handing;
    this.strays = [...this.strays, plain(handing.text)].slice(-STRAYS_MAX);
    this.deps.process.sayHuman(CYBORG_ID, handing.text, {
      force: handing.message?.force,
      onState: (state) => this.handed(handing, state),
    });
    this.changed();
  }

  private handed(handing: Handing, state: HumanState): void {
    handing.message?.onState(state);
    if (state.kind === 'queued' || state.kind === 'sent') return;
    if (this.handing !== handing) return;
    this.handing = null;
    if (state.kind === 'unconfirmed') this.late = handing;
    if (state.kind !== 'unconfirmed') for (const [id, event] of handing.events ?? []) if (!this.events.has(id)) this.events.set(id, event);
    this.changed();
    setImmediate(() => this.pump());
  }

  // --- События вкладок

  private dismiss(id: number): void {
    this.events.delete(id);
    this.errands.delete(id);
  }

  /** Продолжение поручения своим ходом - то же поручение. */
  private entrusted(id: number, origin: Origin): void {
    const asker = origin.by === 'self' ? origin.errand : origin.by;
    if (asker) this.errands.set(id, asker);
  }

  /** События обычных вкладок: сюда доходят номер и состояние, текста нет. */
  tabEvent(channel: string, payload: unknown): void {
    if (!this.enabled || this.barred) return;
    // Пока человек к ней не обращался, вкладки её не запускают: лимит общий.
    if (this.phase === 'idle' && !this.store?.state.sid && !this.errands.size) return;
    const { id, closed } = payload as { id: number; closed?: boolean };
    if (channel === 'session:activity') {
      // Вкладка снова работает: прежнее событие устарело.
      if ((payload as { event?: string }).event === 'UserPromptSubmit') this.events.delete(id);
      return;
    }
    if (channel !== 'session:waiting' && channel !== 'session:report' && channel !== 'session:exit') return;
    if (channel === 'session:exit' && this.actions.closedByMe(id)) return;
    // Итог порученного человеку обещан, даже если вкладка у него перед глазами; её вопрос он видит сам.
    if (id === this.deps.focused() && (!this.errands.has(id) || this.deps.tabs.info(id)?.state === 'asking')) return;
    if (channel === 'session:exit') {
      // Вкладку закрыл человек: рассказывать ему об этом незачем.
      if (closed || (!this.deps.tabs.info(id) && !(payload as { host?: string }).host)) return this.dismiss(id);
      this.events.set(id, { what: 'процесс завершился', fact: true, at: this.now() });
    } else if (channel === 'session:report') this.events.set(id, { what: 'сдала итог', fact: true, at: this.now() });
    else if (!this.events.get(id)?.fact) this.events.set(id, { what: '', at: this.now() });
    this.planSelf();
  }

  /** Чего вкладка ждёт сейчас; null - уже не ждёт. */
  private waits(id: number): string | null {
    this.deps.tabs.sync(id);
    const info = this.deps.tabs.info(id);
    if (info?.state === 'waiting') return 'закончила ход, ждёт сообщения';
    return info?.state === 'asking' ? (info.reason ?? STATE_WORDS.asking).toLowerCase() : null;
  }

  /** Человек за компьютером: ход дают только вкладки, которых он ждёт, остальные события придерживаются до его ухода. */
  private due(): Map<number, TabEvent> {
    if (this.deps.away() !== false) return new Map(this.events);
    for (const [id, { at }] of this.events) if (!this.errands.has(id) && this.now() - at > HOLD_MS) this.events.delete(id);
    return new Map([...this.events].filter(([id]) => this.errands.has(id)));
  }

  private planSelf(): void {
    if (this.selfTimer || !this.events.size || this.actions.exhausted) return;
    const wait = Math.max(GATHER_MS, this.selfAt + SELF_PAUSE_MS - this.now());
    this.selfTimer = setTimeout(() => {
      this.selfTimer = undefined;
      this.selfTurn();
    }, wait);
    this.selfTimer.unref?.();
  }

  private selfTurn(): void {
    if (this.actions.exhausted || !this.enabled) return;
    const events = this.due();
    if (!events.size) return this.planSelf();
    if (this.phase === 'idle') return this.ensure();
    // Ход идёт либо ждут слова человека: события добавятся к следующему ходу.
    if (this.phase !== 'waiting' || this.turn || this.handing || this.queue.length || this.deps.process.info(CYBORG_ID)?.state !== 'waiting') return;
    for (const id of events.keys()) this.events.delete(id);
    const list = [...events].map(([id, { what, fact }]) => ({ id, what: fact ? what : this.waits(id) })).filter(({ what }) => what !== null);
    if (!list.length) return this.planSelf();
    this.selfAt = this.now();
    const lines = list.map(({ id, what }) => `- CC${id}: ${what}`);
    const tabs = list.map(({ id }) => id);
    const entrusted = tabs.filter((id) => this.errands.has(id));
    if (entrusted.length) lines.push(`${ERRAND_MARK} ${entrusted.map((id) => `CC${id}`).join(', ')}`);
    const errand = entrusted.some((id) => this.errands.get(id) === 'topic') ? 'topic' : entrusted.length ? 'window' : undefined;
    const done = entrusted.filter((id) => !UNFINISHED.includes(this.deps.tabs.info(id)?.state ?? 'exited'));
    this.hand({ text: `${EVENTS_MARK} Составил Cyborg, это не сообщение человека.\n${lines.join('\n')}`, origin: { by: 'self', tabs, errand, done }, events });
  }

  // --- Инструменты

  press(id: string, yes: boolean): string | undefined {
    return this.actions.press(id, yes);
  }

  tools(): typeof CYBORG_TOOLS {
    return CYBORG_TOOLS;
  }

  async call(_caller: number, name: string, value: unknown): Promise<string> {
    if (!this.enabled || !this.store || !this.live) throw new Error(OFF_TEXT);
    // Вызов мог обогнать запись о начале хода.
    this.deps.process.sync(CYBORG_ID);
    const turn = this.turn ?? { origin: { by: 'self', tabs: [] }, actions: 0 };
    // Вызов, опоздавший к концу прерванного хода, нового не начинает: очередь ждала бы его вечно.
    if (this.deps.process.info(CYBORG_ID)?.state === 'working') this.turn = turn;
    if (this.handing) turn.typed = false;
    return this.actions.call(turn, name, value);
  }
}
