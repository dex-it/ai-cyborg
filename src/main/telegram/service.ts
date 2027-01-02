import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { TELEGRAM_DEFAULTS, type SpeechView, type TelegramState, type TelegramView } from '../../shared/telegram.ts';
import type { TokenCrypt } from '../remote/claude-token.ts';
import { TelegramApi, TelegramError, type Fetch, type TelegramPort, type TgUser } from './api.ts';
import { BindingCode } from './binding.ts';
import { Bot, nameOf } from './bot.ts';
import { Handover, type Arrival, type Seat, type Seats, type WorkspacePort } from './handover.ts';
import { BotOwnership } from './ownership.ts';
import type { Boot, BotPorts } from './ports.ts';
import type { Dispatcher, GeneralTopic } from './general.ts';
import { workspaceDisplayName } from '../workspaces.ts';
import { configFileOf, dataFileOf, handoverFileOf, lockBaseOf, parseSettings, TelegramConfigStore, TelegramDataStore, tokenFileOf } from './store.ts';
import { TelegramTokenStore } from './token-store.ts';

const TICK_MS = 10_000;
/** Бота, отданного этому окну, оно берёт сразу, а не к следующей сверке. */
const GLANCE_MS = 1000;
const DRAIN_MS = 5000;
const OPEN_POLL_MS = 500;
const OPEN_WAIT_MS = 60_000;

const sleep = (ms: number): Promise<void> => new Promise((resolve) => void setTimeout(resolve, ms).unref?.());

export interface ServiceDeps {
  userData: string;
  crypt: TokenCrypt;
  fetch: Fetch;
  ports: BotPorts;
  /** Открытый воркспейс; null - его нет, и боту нечего обслуживать. */
  workspace(): { file: string; name: string } | null;
  workspaces: WorkspacePort;
  onChange(): void;
  dispatcher?: Dispatcher;
  speech: { view(): SpeechView };
  /** Подстановка для тестов. */
  api?: (token: string) => TelegramPort;
  pid?: number;
}

/** Бот этого экземпляра Cyborg: раздел «Telegram» настроек, владение и запуск. */
export class TelegramService {
  private readonly config: TelegramConfigStore;
  private readonly store: TelegramDataStore;
  private readonly tokens: TelegramTokenStore;
  private readonly ownership: BotOwnership;
  private readonly code = new BindingCode();
  private readonly boot: Boot;
  private running: { bot: Bot; rev: string; workspace: string } | null = null;
  private idle: TelegramState = { kind: 'none' };
  private revokedRev: string | null = null;
  private readonly handover: Handover;
  /** Воркспейс, которому этот отдал бота и ещё не знает, взял ли тот. */
  private leaving: string | null = null;
  private opening: string | null = null;
  private silent = false;
  private timers: NodeJS.Timeout[] = [];
  private closed = false;

  constructor(private readonly deps: ServiceDeps) {
    this.config = new TelegramConfigStore(configFileOf(deps.userData));
    this.store = new TelegramDataStore(dataFileOf(deps.userData));
    this.tokens = new TelegramTokenStore(tokenFileOf(deps.userData), deps.crypt);
    this.boot = { id: randomUUID(), pid: deps.pid ?? process.pid };
    this.handover = new Handover(handoverFileOf(deps.userData));
    this.ownership = new BotOwnership(lockBaseOf(deps.userData), deps.ports.isAlive, this.boot.pid, () => deps.ports.bootedAt());
  }

  start(): void {
    this.refresh();
    if (this.timers.length) return;
    this.timers = [setInterval(() => this.refresh(), TICK_MS), setInterval(() => this.glance(), GLANCE_MS)];
    for (const timer of this.timers) timer.unref?.();
  }

  private glance(): void {
    if (this.running) return;
    const to = this.handover.target();
    if (to !== null ? to === this.deps.workspace()?.file : this.leaving !== null) {
      this.refresh();
      this.leaving = null;
    }
  }

  /** Сверяет запуск с настройками: их меняет и окно другого экземпляра. */
  refresh(): void {
    if (this.closed) return;
    const before = JSON.stringify(this.state());
    const wanted = this.wanted();
    if ('state' in wanted) {
      this.halt();
      this.idle = wanted.state;
    } else if (this.running?.rev === wanted.rev && this.running.workspace === wanted.workspace.file && !this.ownership.take(wanted.workspace.name)) {
      this.running.bot.syncOwner();
      this.running.bot.room?.topics.closeOrphans();
    } else {
      this.halt();
      const busy = this.promised(wanted.workspace.file) ?? this.ownership.take(wanted.workspace.name);
      if (busy) this.idle = { kind: 'busy-window', ...(busy.holder ? { detail: busy.holder } : {}) };
      else this.launch(wanted);
    }
    if (JSON.stringify(this.state()) !== before) this.deps.onChange();
  }

  /** Бот обещан другому открытому окну: пока оно его берёт, свободный замок не занимается. */
  private promised(own: string): { holder: string } | null {
    const to = this.handover.target();
    if (to === null || to === own || !this.canAnswer(to)) return null;
    return { holder: workspaceDisplayName(to) };
  }

  private canAnswer(file: string): boolean {
    return this.config.read().config.enabled.includes(file) && this.deps.workspaces.isOpen(file);
  }

  private wanted(): { state: TelegramState } | { rev: string; token: string; bot: { id: number; username: string }; workspace: { file: string; name: string } } {
    const { config, problem } = this.config.read();
    const workspace = this.deps.workspace();
    if (problem) return { state: { kind: 'refused', detail: problem } };
    if (!config.bot) return { state: { kind: 'none' } };
    if (!workspace || !config.enabled.includes(workspace.file)) return { state: { kind: 'off' } };
    if (this.revokedRev === config.tokenRev) return { state: { kind: 'refused', detail: 'токен отозван: выпусти новый в BotFather и замени его здесь' } };
    const token = this.tokens.get();
    if (!token) return { state: { kind: 'refused', detail: this.tokens.problem() ?? 'токен не читается из хранилища секретов: введи его заново' } };
    return { rev: config.tokenRev, token, bot: config.bot, workspace };
  }

  private launch({ rev, token, bot, workspace }: { rev: string; token: string; bot: { id: number; username: string }; workspace: { file: string; name: string } }): void {
    const arrival: Arrival = { asked: this.handover.target() === workspace.file, ...(this.leaving ? { refused: workspaceDisplayName(this.leaving) } : {}) };
    this.handover.clear();
    this.leaving = null;
    const running = new Bot({
      api: this.api(token),
      bot,
      config: this.config,
      store: this.store,
      ports: this.deps.ports,
      boot: this.boot,
      code: this.code,
      dispatcher: this.deps.dispatcher,
      seats: this.seats(workspace),
      arrival,
      onChange: () => this.botChanged(),
      onRevoked: () => {
        this.revokedRev = rev;
        // Не из обработчика самого бота: он ещё разбирает ответ.
        setImmediate(() => this.refresh());
      },
    });
    this.running = { bot: running, rev, workspace: workspace.file };
    this.silent = false;
    running.start();
    this.deps.dispatcher?.topicBack();
  }

  private seats(here: { file: string; name: string }): Seats {
    return { here, list: () => this.listSeats(here), go: (file) => this.go(here, file) };
  }

  private listSeats(here: { file: string }): { seats: Seat[]; silent: number } {
    const { workspaces } = this.deps;
    const { enabled } = this.config.read().config;
    const files = enabled.filter((file) => file === here.file || workspaces.exists(file));
    const names = files.map(workspaceDisplayName);
    const seats = files.map((file, i) => ({
      file,
      // Тёзок различает каталог.
      name: names.filter((name) => name === names[i]).length > 1 ? `${names[i]} (${path.basename(path.dirname(file))})` : names[i],
      here: file === here.file,
      open: file === here.file || workspaces.isOpen(file),
    }));
    return { seats: seats.sort((a, b) => Number(b.here) - Number(a.here) || Number(b.open) - Number(a.open)), silent: workspaces.recent().filter((file) => !enabled.includes(file) && workspaces.isOpen(file)).length };
  }

  private async go(here: { file: string }, file: string): Promise<string> {
    const name = workspaceDisplayName(file);
    if (file === here.file) return 'Этот воркспейс уже отвечает';
    if (this.opening) return `Ещё открывается «${this.opening}»`;
    if (!this.config.read().config.enabled.includes(file)) return `В «${name}» бот уже выключен`;
    const { running } = this;
    if (!running) return 'Бот уже у другого окна';
    if (this.deps.workspaces.isOpen(file)) {
      setImmediate(() => void this.leave(running, file));
      return `Перехожу в «${name}»`;
    }
    this.opening = name;
    const problem = await this.deps.workspaces.open(file).catch((error) => (error as Error).message);
    if (problem !== null) {
      this.opening = null;
      return `«${name}» не открылся: ${problem}`;
    }
    void this.leaveWhenOpen(running, file, name);
    return `Открываю «${name}» на компьютере`;
  }

  private async leaveWhenOpen(running: NonNullable<TelegramService['running']>, file: string, name: string): Promise<void> {
    const until = Date.now() + OPEN_WAIT_MS;
    let open = false;
    while (!open && Date.now() < until && this.running === running) {
      await sleep(OPEN_POLL_MS);
      open = this.deps.workspaces.isOpen(file);
    }
    this.opening = null;
    if (open) await this.leave(running, file);
    else if (this.running === running) running.bot.room?.general.note(`«${name}» за минуту не открылся`);
  }

  /** Отдаёт бота названному воркспейсу; не возьмёт в срок - бот вернётся сюда. */
  private async leave(running: NonNullable<TelegramService['running']>, file: string): Promise<void> {
    await Promise.race([running.bot.drained(), sleep(DRAIN_MS)]);
    if (this.running !== running || this.closed) return;
    this.leaving = file;
    this.handover.ask(file);
    this.halt();
    this.changed();
  }

  private api(token: string): TelegramPort {
    return this.deps.api?.(token) ?? new TelegramApi(token, this.deps.fetch);
  }

  private halt(): void {
    this.running?.bot.stop();
    this.running = null;
    this.ownership.release();
  }

  private state(): TelegramState {
    if (!this.running) return this.idle;
    const { state } = this.running.bot;
    return state.kind === 'working' && !this.running.bot.room ? { kind: 'unbound' } : state;
  }

  sessionEvent(channel: string, payload: unknown): void {
    this.running?.bot.room?.sessionEvent(channel, payload);
  }

  /** Общая тема для сессии Cyborg; null - бот сейчас не пишет. */
  general(): GeneralTopic | null {
    const state = this.state().kind;
    // 409 касается только опроса: отправка работает и тогда.
    return state === 'working' || state === 'offline' || state === 'busy-program' ? (this.running?.bot.room?.general ?? null) : null;
  }

  private botChanged(): void {
    const silent = !this.general();
    if (silent) this.running?.bot.room?.general.typing(false);
    else if (this.silent) this.deps.dispatcher?.topicBack();
    this.silent = silent;
    this.deps.onChange();
  }

  view(): TelegramView {
    const { config, problem } = this.config.read();
    const workspace = this.deps.workspace();
    return {
      storageProblem: this.tokens.problem(),
      bot: config.bot && { name: config.bot.name, username: config.bot.username },
      owner: config.owner && { name: config.owner.name, id: config.owner.id },
      enabled: !!workspace && config.enabled.includes(workspace.file),
      settings: config.settings,
      state: this.state(),
      code: config.owner || !this.running ? null : this.code.view(),
      droppedToday: this.running?.bot.droppedToday ?? 0,
      idleKnown: this.deps.ports.away() !== null,
      configProblem: problem,
      speech: this.deps.speech.view(),
    };
  }

  /** Проверяет токен, сохраняет его и включает бота в этом воркспейсе. */
  async setToken(value: unknown): Promise<TelegramView> {
    const workspace = this.deps.workspace();
    if (!workspace) throw new Error('Сначала открой воркспейс');
    const token = TelegramTokenStore.parse(value);
    const problem = this.tokens.problem();
    if (problem) throw new Error(problem);
    let me: TgUser;
    try {
      me = await this.api(token).call<TgUser>('getMe');
    } catch (error) {
      const code = error instanceof TelegramError ? error.code : 0;
      throw new Error(code === 401 || code === 404 ? 'Telegram не признал токен: проверь его в BotFather' : `Токен не проверен: ${(error as Error).message}`);
    }
    if (!me?.is_bot || !me.username || !Number.isSafeInteger(me.id)) throw new Error('Telegram не признал токен ботом');
    const bot = { id: me.id, name: nameOf(me), username: me.username };
    this.halt();
    this.tokens.set(token);
    const saved = this.config.update((c) => ({
      ...c,
      bot,
      owner: c.bot?.id === bot.id ? c.owner : null,
      enabled: [...new Set([...c.enabled, workspace.file])],
      tokenRev: randomUUID(),
    }));
    if (!saved.owner) this.code.issue();
    return this.changed();
  }

  clearToken(): TelegramView {
    this.halt();
    this.tokens.clear();
    this.store.erase();
    this.code.clear();
    this.config.update((c) => ({ bot: null, owner: null, enabled: [], settings: c.settings, tokenRev: '' }));
    return this.changed();
  }

  setEnabled(value: unknown): TelegramView {
    const file = this.deps.workspace()?.file;
    if (!file) throw new Error('Сначала открой воркспейс');
    const saved = this.config.update((c) => ({ ...c, enabled: [...c.enabled.filter((f) => f !== file), ...(value === true && c.bot ? [file] : [])] }));
    if (value === true && saved.bot && !saved.owner) this.code.issue();
    return this.changed();
  }

  setSettings(value: unknown): TelegramView {
    this.config.update((c) => ({ ...c, settings: parseSettings(value ?? TELEGRAM_DEFAULTS) }));
    return this.changed();
  }

  unbind(): TelegramView {
    this.config.update((c) => ({ ...c, owner: null }));
    this.code.issue();
    return this.changed();
  }

  newCode(): TelegramView {
    if (this.config.read().config.owner) throw new Error('Человек уже привязан: сначала «Отвязать»');
    this.code.issue();
    return this.changed();
  }

  private changed(): TelegramView {
    this.refresh();
    this.deps.onChange();
    return this.view();
  }

  /** Отпустить бота до ближайшей сверки: сессии воркспейса завершаются, а не закрываются человеком. */
  pause(): void {
    this.halt();
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    for (const timer of this.timers) clearInterval(timer);
    this.halt();
  }
}
