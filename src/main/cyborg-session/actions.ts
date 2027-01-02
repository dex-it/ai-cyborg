import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { actionText, type CyborgAction, type CyborgCard, type CyborgOutcome } from '../../shared/cyborg.ts';
import { gestureLabel, type Applies } from '../../shared/actions.ts';
import type { ButtonCall } from '../../shared/buttons.ts';
import { clip, visible } from '../clean-text.ts';
import type { SessionInfo } from '../sessions.ts';
import { ADD_BUTTON_TOOL, BUTTON_TOOLS, DISABLE_BUTTON_TOOL, LIST_BUTTONS_TOOL } from './button-tools.ts';
import type { CyborgDeps, Origin, Turn } from './ports.ts';
import { ATTENDED, type CyborgStore, type Unattended } from './store.ts';
import { args, CLOSE_TOOL, describe, MRS_TOOL, OPEN_TOOL, OVERVIEW_TOOL, PROJECT_TOOL, readAnswer, READ_ITEM_TOOL, READ_TOOL, reasonOf, SEND_TOOL, TAKE_TOOL, TASKS_TOOL, TURN_MAX, validateClose, validateOpen, validateSendTo, validateWait, WAIT_TOOL, type CyborgProject } from './tools.ts';
import { describeItem, describeMrs, describeTasks, findProject, INTENT_WORDS, jiraItem, mrItem, taskItem, validateTake, type Taken, type WorkItem } from './work.ts';

export const STREAK_MAX = 30;
export const CARD_TTL_MS = 10 * 60_000;
const WHAT_MAX = 600;
const LINE_MAX = 400;
const PART_MAX = 60;
const REFUSED_TEXT_MAX = 2000;
export const STREAK_TEXT = `Остановилась: ${STREAK_MAX} действий без вашего ответа`;

interface Result {
  what: string;
  outcome: CyborgOutcome;
}

type Run = (origin: Origin) => Promise<Result[] | Draft>;

interface Card {
  view: CyborgCard;
  origin: Origin;
  run: Run;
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
  run: Run;
}

interface Refusal {
  problem: string;
  what: string;
  reason: string;
  text?: string;
}

/** Строка человеку: чужой текст не подделает вторую и не спрячет знак. */
const line = (text: string, max = LINE_MAX): string => clip(visible(text.replace(/\s+/g, ' ').trim()), max);

const isDraft = (v: Result[] | Draft): v is Draft => !Array.isArray(v);

export const STATE_WORDS: Record<SessionInfo['state'], string> = { starting: 'запускается', working: 'работает', waiting: 'ждёт сообщения', asking: 'ждёт человека', exited: 'завершилась' };

const busy = (tab: SessionInfo): boolean => tab.state === 'working' || tab.state === 'starting' || tab.state === 'asking';
const dangers = (tab: SessionInfo): string[] => [busy(tab) ? 'busy' : '', tab.queued ? 'queued' : '', tab.link === 'offline' ? 'offline' : ''].filter(Boolean);
const dangerous = (tab: SessionInfo): boolean => dangers(tab).length > 0;
const names = (ids: number[]): string => ids.map((id) => `CC${id}`).join(', ');
const originText = (origin: Origin): string => (origin.by === 'self' ? `сама${origin.tabs.length ? `, после события ${names(origin.tabs)}` : ''}` : 'по вашему сообщению');

const stateOf = (tab: SessionInfo): string => [tab.state === 'asking' && tab.reason ? tab.reason.toLowerCase() : STATE_WORDS[tab.state], tab.link === 'offline' ? 'нет связи с хостом' : ''].filter(Boolean).join(', ');

const textOf = (value: unknown, key: string): string | undefined => {
  const text = (value as Record<string, unknown> | null)?.[key];
  return typeof text === 'string' && text ? clip(text, REFUSED_TEXT_MAX) : undefined;
};

const WINDOW_ONLY = 'кнопки, пункты дерева и их команды доступны только в ходе, который человек начал сам в окне «Сессия Cyborg»: сообщение из Telegram и событие вкладок этого права не дают. Скажи человеку написать просьбу там; вызов в этом ходе не повторяй';
const PLACE_WORDS: Record<ButtonCall['place'], string> = { bar: 'кнопку полосы', tree: 'пункт дерева', mr: 'кнопку запуска у MR', task: 'кнопку запуска у задачи', jira: 'кнопку запуска у задачи Jira' };
const APPLIES_WORDS: Record<Applies, string> = { file: 'у файлов', dir: 'у каталогов', root: 'у корней', any: 'у любой строки' };
const FIELD_WORDS: Record<NonNullable<ButtonCall['reset']>[number], string> = { text: 'текст', submit: 'отправка', hotkey: 'сочетание', description: 'подсказка', applies: 'применимость', mask: 'маска', gesture: 'жест' };

/** Что именно меняет вызов, по строке на поле: человек решает по карточке. */
function controlLines(call: ButtonCall, mac: boolean): string[] {
  const kind =
    call.kind === 'console'
      ? `Команда оболочки, ${call.mode === 'background' ? 'в фоне' : 'в окне терминала'}`
      : call.submit !== undefined
        ? `Текст сессии, ${call.submit ? 'отправляется сразу' : 'только вставляется в строку ввода'}`
        : call.text !== undefined
          ? 'Промпт новой сессии'
          : '';
  return [
    call.newLabel !== undefined ? `Новая подпись: «${call.newLabel}»` : '',
    kind,
    call.hotkey !== undefined ? (call.hotkey === null ? 'Сочетание снимается' : `Сочетание: ${call.hotkey}`) : '',
    call.gesture !== undefined ? (call.gesture === null ? 'Жест снимается' : `Жест: ${gestureLabel(call.gesture, mac)}`) : '',
    call.applies !== undefined ? `Показывается ${APPLIES_WORDS[call.applies]}` : '',
    call.mask !== undefined ? `Маска имени: ${call.mask || 'любое имя'}` : '',
    call.description !== undefined ? `Подсказка: ${call.description}` : '',
    call.reset?.length ? `Вернуть к исходному: ${call.reset.map((field) => FIELD_WORDS[field]).join(', ')}` : '',
  ].filter(Boolean);
}

export interface ActionHost {
  store(): CyborgStore | null;
  changed(): void;
  /** Вкладку закрывает сама сессия: её события рассказывать незачем. */
  closing(id: number): void;
  /** Вкладке передана работа либо её велено дождаться: итог ждёт тот, кто начал ход. */
  entrusted(id: number, origin: Origin): void;
}

/** Действия сессии Cyborg: пределы, карточки, исполнение и строки человеку. */
export class CyborgActions {
  private readonly cards = new Map<string, Card>();
  private readonly closing = new Set<number>();
  /** MR и задачи полученных списков по id проекта. */
  private readonly seen = new Map<string, Map<string, WorkItem>>();

  constructor(
    private readonly deps: CyborgDeps,
    private readonly host: ActionHost,
  ) {}

  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  /** Сообщение человека обнуляет всё, что копилось без него. */
  newSay(): void {
    this.mark(ATTENDED);
  }

  private get since(): Unattended {
    return this.host.store()?.state.since ?? ATTENDED;
  }

  private mark(change: Partial<Unattended>): void {
    const since = { ...this.since, ...change };
    if ((Object.keys(since) as (keyof Unattended)[]).some((key) => since[key] !== this.since[key])) this.host.store()?.update({ since });
  }

  /** 30 действий без человека: дальше ждут его. */
  get exhausted(): boolean {
    return this.since.streak >= STREAK_MAX;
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
      // Каталог, задачу и запрос удалённой вкладки тоже называет её хост.
      if (tabs.some((tab) => tab.host)) this.mark({ remote: true });
      return describe(this.deps.projects(), tabs, this.views.map((c) => c.title), this.project);
    }
    if (name === READ_TOOL) {
      const read = readAnswer(value, this.tabs());
      if (typeof read === 'string') throw new Error(read);
      if (read.tab.host) this.mark({ remote: true });
      return read.text;
    }
    if (name === OPEN_TOOL) return this.act(turn, 1, this.openDraft(value), this.since.remote || this.since.foreign);
    if (name === SEND_TOOL) {
      const draft = this.sendDraft(value);
      return this.act(turn, 1, draft, this.since.foreign || (this.since.remote && !draft.remote));
    }
    if (name === CLOSE_TOOL) {
      const draft = this.closeDraft(value);
      return this.act(turn, draft.tabs.length || 1, draft, draft.tabs.length > 1 || this.since.closed || draft.tabs.some(dangerous));
    }
    if (name === WAIT_TOOL) return this.act(turn, 1, this.waitDraft(value, turn.origin), false);
    if (name === PROJECT_TOOL) return this.setProject(turn, value);
    if (name === MRS_TOOL || name === TASKS_TOOL) return this.list(turn, name, value);
    if (name === READ_ITEM_TOOL) return this.readItem(turn, value);
    if (name === TAKE_TOOL) {
      const draft = this.takeDraft(value);
      return this.act(turn, draft.count, draft, turn.origin.by === 'self' && (this.since.remote || this.since.foreign));
    }
    if (BUTTON_TOOLS.includes(name)) return this.controls(turn, name, value);
    throw new Error(`инструмент ${name} недоступен этой сессии`);
  }

  // --- Кнопки, пункты дерева и кнопки запуска

  private async controls(turn: Turn, name: string, value: unknown): Promise<string> {
    if (!turn.typed) throw new Error(WINDOW_ONLY);
    // Тексты кнопок проекта приходят из репозитория: они такие же чужие, как описание MR.
    this.mark({ foreign: true });
    if (name === LIST_BUTTONS_TOOL) return this.deps.controls.list(this.chosen(turn, value).id);
    return this.act(turn, 1, this.controlDraft(name, value), true);
  }

  private controlDraft(name: string, value: unknown): Draft | Refusal {
    const { project: _project, reason: _reason, ...call } = args(value);
    const reason = reasonOf(value);
    const refuse = (problem: string): Refusal => ({ problem, what: 'Кнопки и пункты не изменены', reason, text: textOf(value, 'text') });
    const project = call.layer === 'all' ? undefined : this.pick(value);
    if (typeof project === 'string') return refuse(project);
    let checked: ButtonCall;
    try {
      checked = this.deps.controls.check(name, call, project?.id);
    } catch (error) {
      return refuse((error as Error).message);
    }
    const yes = name === ADD_BUTTON_TOOL ? 'Добавить' : name === DISABLE_BUTTON_TOOL ? (checked.disabled === false ? 'Включить' : 'Выключить') : 'Изменить';
    return {
      what: `${yes} ${PLACE_WORDS[checked.place]} «${checked.label}» ${project ? `в проекте ${project.name}` : 'во всех проектах'}`,
      lines: controlLines(checked, process.platform === 'darwin'),
      yes,
      no: 'Отмена',
      ...(checked.text !== undefined ? { text: checked.text } : {}),
      reason,
      run: async () => [{ what: this.deps.controls.apply(name, call, project?.id), outcome: 'done' }],
    };
  }

  // --- Проект, MR и задачи

  /** Запомненный проект; удалённый из воркспейса не считается. */
  get project(): CyborgProject | null {
    const id = this.host.store()?.state.project;
    return (id && this.deps.projects().find((p) => p.id === id)) || null;
  }

  private setProject(turn: Turn, value: unknown): Promise<string> | string {
    const project = findProject(args(value).project, this.deps.projects());
    const same = typeof project !== 'string' && project.id === this.project?.id;
    if (same) return `Проект ${project.name} уже выбран.`;
    const problem = typeof project === 'string' ? project : turn.origin.by === 'self' ? 'проект меняет человек, а этот ход начат событием вкладки' : undefined;
    const reason = reasonOf(value);
    if (problem !== undefined || typeof project === 'string') return this.act(turn, 1, { problem: problem ?? '', what: 'Проект не выбран', reason }, false);
    const run: Run = async () => [this.remember(project)];
    return this.act(turn, 1, { what: `Работать с проектом ${project.name}`, lines: [], yes: 'Да', no: 'Нет', reason, run }, false);
  }

  private remember(project: CyborgProject): Result {
    this.host.store()?.update({ project: project.id });
    return { what: `Работаю с проектом ${project.name}`, outcome: 'done' };
  }

  /** Названный проект либо запомненный, либо единственный; строка - чего не хватает. */
  private pick(value: unknown): CyborgProject | string {
    const projects = this.deps.projects();
    const { project } = args(value);
    if (project !== undefined) return findProject(project, projects);
    return this.project ?? (projects.length === 1 ? projects[0] : `проект не выбран: спроси человека, с каким он работает. Есть: ${projects.map((p) => p.name).join(', ') || 'ни одного'}`);
  }

  /** Первый названный проект запоминается сам: второго вопроса о нём человек не ждёт. */
  private chosen(turn: Turn, value: unknown): CyborgProject {
    const project = this.pick(value);
    if (typeof project === 'string') throw new Error(project);
    if (!this.project && turn.origin.by !== 'self' && this.deps.projects().length > 1) this.log(turn.origin, {}, this.remember(project));
    return project;
  }

  private async list(turn: Turn, name: string, value: unknown): Promise<string> {
    const project = this.chosen(turn, value);
    const all = args(value).filter === 'all';
    const tabOf = this.deps.work.tab.bind(this.deps.work);
    if (name === MRS_TOOL) {
      const { mrs, problems } = await this.deps.work.mrs(project.id, all ? 'all' : 'mine');
      this.keep(project, mrs.map(mrItem));
      return describeMrs(project, mrs, problems, tabOf);
    }
    const { tasks, issues, problems } = await this.deps.work.tasks(project.id, !all);
    this.keep(project, [...tasks.map(taskItem), ...issues.map((issue) => jiraItem(issue, project))]);
    return describeTasks(project, tasks, issues, problems, tabOf);
  }

  private keep(project: CyborgProject, items: WorkItem[]): void {
    const seen = this.seen.get(project.id) ?? new Map<string, WorkItem>();
    for (const item of items) seen.set(item.id, item);
    this.seen.set(project.id, seen);
    if (items.length) this.mark({ foreign: true });
  }

  private async readItem(turn: Turn, value: unknown): Promise<string> {
    const project = this.chosen(turn, value);
    const { id } = args(value);
    const item = typeof id === 'string' ? this.seen.get(project.id)?.get(id) : undefined;
    if (!item) throw new Error(`такого id нет в полученных списках проекта ${project.name}: вызови list_mrs или list_tasks`);
    const details = await this.deps.work.read(project.id, item.start);
    this.mark({ foreign: true });
    return describeItem(item, details);
  }

  private takeDraft(value: unknown): (Draft | Refusal) & { count: number } {
    const reason = reasonOf(value);
    const project = this.pick(value);
    const valid = typeof project === 'string' ? project : validateTake(value, project, this.seen.get(project.id));
    if (typeof project === 'string' || typeof valid === 'string') return { problem: String(valid), what: 'В работу не взято', reason, count: 1 };
    const lineOf = ({ item, intent, repo }: Taken): string => `${item.label}${intent ? `: ${INTENT_WORDS[intent]}` : ''}, каталог ${path.basename(repo)}`;
    return {
      what: `Взять в работу в проекте ${project.name}: ${valid.map((t) => t.item.label).join(', ')}`,
      lines: valid.map(lineOf),
      yes: 'Взять',
      no: 'Не брать',
      reason,
      count: valid.length,
      run: async (origin) => {
        const again = this.deps.projects().find((p) => p.id === project.id);
        const results: Result[] = [];
        for (const taken of valid) results.push(await this.takeOne(again, taken, origin));
        return results;
      },
    };
  }

  private async takeOne(project: CyborgProject | undefined, { item, repo, intent }: Taken, origin: Origin): Promise<Result> {
    const busyTab = this.deps.work.tab(item.start);
    if (busyTab !== null) return { what: `${item.label} уже ведёт вкладка CC${busyTab}, новая не открыта`, outcome: 'done' };
    try {
      if (!project?.repos.includes(repo)) throw new Error('репозитория уже нет в проекте');
      const id = await this.deps.work.start(project.id, repo, item.start, intent);
      this.host.entrusted(id, origin);
      return { what: `Открыта вкладка CC${id} в ${project.name} · ${path.basename(repo)}: ${item.label}${intent ? `, ${INTENT_WORDS[intent]}` : ''}`, outcome: 'done' };
    } catch (error) {
      return { what: `${item.label} - вкладка не открыта: ${(error as Error).message}`, outcome: 'failed' };
    }
  }

  private tabs(): SessionInfo[] {
    for (const { id } of this.deps.tabs.all()) this.deps.tabs.sync(id);
    return this.deps.tabs.all();
  }

  /** Одно действие: предел, отказ, карточка либо исполнение; отказ тоже идёт в счёт, иначе он вытеснил бы журнал. */
  private async act(turn: Turn, count: number, draft: (Draft & { problem?: undefined }) | Refusal, ask: boolean): Promise<string> {
    const { origin } = turn;
    const limit = this.limit(turn, count);
    if (limit) {
      if (!this.exhausted && !turn.refused) this.log(origin, draft, { what: `${draft.what} - отказ: ${limit}`, outcome: 'failed' });
      turn.refused = true;
      throw new Error(limit);
    }
    turn.actions += count;
    this.mark({ streak: this.since.streak + count });
    try {
      if (draft.problem !== undefined) {
        this.log(origin, draft, { what: `${draft.what} - отказ: ${draft.problem}`, outcome: 'failed' });
        throw new Error(draft.problem);
      }
      if (ask) {
        this.askCard(origin, draft);
        return 'Ждёт подтверждения человека: Cyborg показал ему карточку и исполнит сам по нажатию. Вызов не повторяй.';
      }
      const done = await draft.run(origin);
      if (isDraft(done)) {
        this.askCard(origin, done);
        return 'Состояние сменилось, пока шёл вызов: ждёт подтверждения человека, исполнит Cyborg.';
      }
      for (const result of done) this.log(origin, draft, result);
      const failed = done.filter((r) => r.outcome === 'failed');
      if (failed.length) throw new Error(done.map((r) => r.what).join('; '));
      return `${done.map((r) => r.what).join('; ')}. Человеку об этом сказано.`;
    } finally {
      if (this.exhausted) this.sayStopped();
    }
  }

  private limit(turn: Turn, count: number): string | null {
    const left = STREAK_MAX - this.since.streak;
    if (left <= 0) return `предел ${STREAK_MAX} действий без сообщения человека: дождись его`;
    if (count > left) return `предел ${STREAK_MAX} действий без сообщения человека: осталось ${left}`;
    return turn.actions + count > TURN_MAX ? `предел ${TURN_MAX} действий за ход: расскажи человеку, что осталось` : null;
  }

  private sayStopped(): void {
    this.host.store()?.append({ at: this.now(), what: STREAK_TEXT, outcome: 'failed', origin: '' });
    this.say(STREAK_TEXT);
    this.host.changed();
  }

  private openDraft(value: unknown): Draft | Refusal {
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
      run: async (origin) => {
        const again = validateOpen(value, this.deps.projects());
        if (typeof again === 'string') return [{ what: `Вкладка в ${place} не открыта: ${again}`, outcome: 'failed' }];
        try {
          const id = await this.deps.tabs.open(project.id, repo, `[Cyborg] ${task}`);
          this.host.entrusted(id, origin);
          return [{ what: `Открыта вкладка CC${id} в ${place}`, outcome: 'done' }];
        } catch (error) {
          return [{ what: `Вкладка в ${place} не открыта: ${(error as Error).message}`, outcome: 'failed' }];
        }
      },
    };
  }

  private sendDraft(value: unknown): (Draft | Refusal) & { remote: boolean } {
    const reason = reasonOf(value);
    const valid = validateSendTo(value, this.tabs());
    const target = (value as { id?: unknown } | null)?.id;
    if (typeof valid === 'string') return { problem: valid, what: `Сообщение для CC${Number.isInteger(target) ? target : '?'} не отправлено`, reason, text: textOf(value, 'message'), remote: false };
    const { tab, message } = valid;
    return {
      what: `Отправить сообщение вкладке ${this.nameOf(tab)}`,
      lines: [`${this.titleOf(tab)}: ${stateOf(tab)}`],
      yes: 'Отправить',
      no: 'Не отправлять',
      text: message,
      reason,
      remote: !!tab.host,
      run: async (origin) => {
        const again = validateSendTo({ id: tab.id, message }, this.tabs());
        if (typeof again === 'string') return [{ what: `Сообщение для CC${tab.id} не отправлено: ${again}`, outcome: 'failed' }];
        try {
          const sent = await this.deps.tabs.say(tab.id, `[Cyborg → CC${tab.id}] ${message}`);
          this.host.entrusted(tab.id, origin);
          return [{ what: `${sent === 'queued' ? 'В очередь' : 'Отправлено'} вкладке ${this.nameOf(tab)}`, outcome: 'done' }];
        } catch (error) {
          this.heard(tab);
          return [{ what: `Сообщение для CC${tab.id} не отправлено: ${(error as Error).message}`, outcome: 'failed' }];
        }
      },
    };
  }

  private waitDraft(value: unknown, origin: Origin): Draft | Refusal {
    const reason = reasonOf(value);
    const valid = origin.by === 'self' && !origin.errand ? 'ждать вкладку просит человек, а этот ход начат событием вкладки' : validateWait(value, this.tabs());
    if (typeof valid === 'string') return { problem: valid, what: 'Отметка «жду вкладку» не поставлена', reason };
    return {
      what: `Ждать вкладку ${this.nameOf(valid)}`,
      lines: [],
      yes: 'Ждать',
      no: 'Не ждать',
      reason,
      run: async (by) => {
        this.host.entrusted(valid.id, by);
        return [{ what: `Жду вкладку ${this.nameOf(valid)}`, outcome: 'done' }];
      },
    };
  }

  /** Слова хоста в итоге вызова - такой же чужой текст, как ответ его вкладки. */
  private heard(tab: SessionInfo): void {
    if (tab.host) this.mark({ remote: true });
  }

  private closeDraft(value: unknown): (Draft | Refusal) & { tabs: SessionInfo[] } {
    const valid = validateClose(value, this.tabs());
    if (typeof valid === 'string') return { problem: valid, what: 'Вкладки не закрыты', reason: reasonOf(value), tabs: [] };
    return this.closeOf(valid, reasonOf(value));
  }

  private closeOf(tabs: SessionInfo[], reason: string): Draft & { tabs: SessionInfo[] } {
    const warned = new Map(tabs.map((t) => [t.id, dangers(t)]));
    return {
      what: `Закрыть ${tabs.length > 1 ? 'вкладки' : 'вкладку'} ${names(tabs.map((t) => t.id))}`,
      lines: tabs.map((t) => `${this.titleOf(t)}: ${stateOf(t)}${t.queued ? `, в очереди сообщений: ${t.queued}` : ''}${busy(t) ? ' - работа оборвётся' : ''}`),
      yes: 'Закрыть',
      no: 'Оставить',
      reason,
      tabs,
      run: async (origin) => {
        const now = this.tabs();
        const present = tabs.map((t) => now.find((n) => n.id === t.id)).filter((t) => t !== undefined);
        // Чем грозит закрытие теперь, карточка ещё не говорила.
        if (present.some((t) => dangers(t).some((d) => !warned.get(t.id)?.includes(d)))) return this.closeOf(present, reason);
        this.mark({ closed: true });
        const gone = tabs.filter((t) => !present.some((p) => p.id === t.id)).map((t): Result => ({ what: `Вкладка CC${t.id} уже закрыта`, outcome: 'done' }));
        return [...gone, ...(await Promise.all(present.map((t) => this.closeTab(t, origin))))];
      },
    };
  }

  private async closeTab(tab: SessionInfo, origin: Origin): Promise<Result> {
    const title = this.nameOf(tab);
    this.closing.add(tab.id);
    this.host.closing(tab.id);
    try {
      const left = await this.deps.tabs.close(tab.id, (text) => this.log(origin, {}, { what: `Вкладка ${title}, поздний ответ хоста: ${text}`, outcome: 'done' }));
      if (left) this.heard(tab);
      return { what: `Закрыта вкладка ${title}${left ? `: ${left}` : ''}`, outcome: 'done' };
    } catch (error) {
      this.closing.delete(tab.id);
      this.heard(tab);
      return { what: `Вкладка ${title} не закрыта: ${(error as Error).message}`, outcome: 'failed' };
    }
  }

  private nameOf(tab: SessionInfo, task = tab.ref): string {
    const project = this.deps.projects().find((p) => p.id === tab.project)?.name;
    return [`CC${tab.id}`, project, task ?? path.basename(tab.dirs[0] ?? ''), tab.host].map((part) => line(part ?? '', PART_MAX)).filter(Boolean).join(' · ');
  }

  /** С задачей словами вкладки: только для строк карточки, в строку действия текст вкладки не идёт. */
  private titleOf(tab: SessionInfo): string {
    return this.nameOf(tab, tab.ref ?? tab.summary);
  }

  // --- Карточки

  private askCard(origin: Origin, draft: Draft): void {
    const id = randomUUID();
    const view: CyborgCard = {
      id,
      title: `${line(draft.what)}?`,
      lines: draft.lines.map((l) => line(l)),
      ...(origin.by === 'self' && draft.reason ? { reason: line(draft.reason) } : {}),
      ...(draft.text ? { text: visible(draft.text) } : {}),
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
      void card.run(card.origin).then(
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
      what: line(what, WHAT_MAX),
      outcome,
      origin: originText(origin),
      ...(origin.by === 'self' && reason ? { reason: line(reason) } : {}),
      ...(text ? { text: visible(text) } : {}),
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
