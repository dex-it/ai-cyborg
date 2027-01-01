import { randomUUID } from 'node:crypto';
import { TELEGRAM_DEFAULTS, type TelegramState, type TelegramView } from '../../shared/telegram.ts';
import type { TokenCrypt } from '../remote/claude-token.ts';
import { TelegramApi, TelegramError, type Fetch, type TelegramPort, type TgUser } from './api.ts';
import { BindingCode } from './binding.ts';
import { Bot, nameOf } from './bot.ts';
import { BotOwnership } from './ownership.ts';
import type { Boot, BotPorts } from './ports.ts';
import type { Dispatcher, GeneralTopic } from './general.ts';
import { configFileOf, dataFileOf, lockBaseOf, parseSettings, TelegramConfigStore, TelegramDataStore, tokenFileOf } from './store.ts';
import { TelegramTokenStore } from './token-store.ts';

const TICK_MS = 10_000;

export interface ServiceDeps {
  userData: string;
  crypt: TokenCrypt;
  fetch: Fetch;
  ports: BotPorts;
  /** Открытый воркспейс; null - его нет, и боту нечего обслуживать. */
  workspace(): { file: string; name: string } | null;
  onChange(): void;
  dispatcher?: Dispatcher;
  /** Подстановка для тестов. */
  api?: (token: string) => TelegramPort;
  pid?: number;
}

/** Бот этого экземпляра Cyborg: окно «Telegram», владение и запуск. */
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
  private timer: NodeJS.Timeout | null = null;
  private closed = false;

  constructor(private readonly deps: ServiceDeps) {
    this.config = new TelegramConfigStore(configFileOf(deps.userData));
    this.store = new TelegramDataStore(dataFileOf(deps.userData));
    this.tokens = new TelegramTokenStore(tokenFileOf(deps.userData), deps.crypt);
    this.boot = { id: randomUUID(), pid: deps.pid ?? process.pid };
    this.ownership = new BotOwnership(lockBaseOf(deps.userData), deps.ports.isAlive, this.boot.pid, () => deps.ports.bootedAt());
  }

  start(): void {
    this.refresh();
    this.timer ??= setInterval(() => this.refresh(), TICK_MS);
    this.timer.unref?.();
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
      const busy = this.ownership.take(wanted.workspace.name);
      if (busy) this.idle = { kind: 'busy-window', ...(busy.holder ? { detail: busy.holder } : {}) };
      else this.launch(wanted);
    }
    if (JSON.stringify(this.state()) !== before) this.deps.onChange();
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

  private launch({ rev, token, bot, workspace }: { rev: string; token: string; bot: { id: number; username: string }; workspace: { file: string } }): void {
    const running = new Bot({
      api: this.api(token),
      bot,
      config: this.config,
      store: this.store,
      ports: this.deps.ports,
      boot: this.boot,
      code: this.code,
      dispatcher: this.deps.dispatcher,
      onChange: () => this.deps.onChange(),
      onRevoked: () => {
        this.revokedRev = rev;
        // Не из обработчика самого бота: он ещё разбирает ответ.
        setImmediate(() => this.refresh());
      },
    });
    this.running = { bot: running, rev, workspace: workspace.file };
    running.start();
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
    return state === 'working' || state === 'offline' ? (this.running?.bot.room?.general ?? null) : null;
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
    if (this.timer) clearInterval(this.timer);
    this.halt();
  }
}
