import type { CyborgAction, CyborgCard, CyborgView } from '../../shared/cyborg.ts';
import type { CyborgOutput } from '../../shared/cyborg-window.ts';
import type { HumanMessage } from '../human-message.ts';
import type { LaunchSpec, SayResult, SessionInfo } from '../sessions.ts';
import type { CyborgProject } from './tools.ts';

/** Общая тема бота; null у порта - бот не работает. */
export interface CyborgTopic {
  /** Чат привязанного человека. */
  readonly human: number;
  note(text: string, options?: { silent?: boolean; replyTo?: number }): void;
  answer(text: string, options?: { silent?: boolean }): void;
  action(action: CyborgAction, options: { silent: boolean }): void;
  /** press - решение из темы; возвращает снятие карточки с исходом. */
  card(card: CyborgCard, options: { silent: boolean }, press: (yes: boolean) => string | undefined): (outcome: string) => void;
  typing(on: boolean): void;
  /** «Только причина»: тексты в тему не идут. */
  reasonOnly(): boolean;
}

/** Обычные вкладки всех проектов. */
export interface TabsPort {
  all(): SessionInfo[];
  info(id: number): SessionInfo | null;
  sync(id: number): void;
  say(id: number, text: string): Promise<SayResult>;
  open(project: string, repo: string, prompt: string): Promise<number>;
  /** Строка - что осталось после закрытия (клоны на хосте); late - исход, пришедший после отказа по времени. */
  close(id: number, late: (text: string) => void): Promise<string>;
}

/** Свой SessionManager: процесс с номером 0. */
export interface CyborgProcess {
  launch(id: number, spec: LaunchSpec): void;
  info(id: number): SessionInfo | null;
  sync(id: number): void;
  sayHuman(id: number, text: string, message: HumanMessage): void;
  write(id: number, data: unknown): void;
  resize(id: number, cols: unknown, rows: unknown): void;
  kill(id: number): void;
  terminate(id: number): Promise<void>;
}

export interface CyborgDeps {
  /** Каталог сессии Cyborg в данных приложения. */
  root: string;
  process: CyborgProcess;
  check(spec: LaunchSpec, signal: AbortSignal): Promise<string | null>;
  tabs: TabsPort;
  projects(): CyborgProject[];
  workspace(): { file: string; name: string } | null;
  topic(): CyborgTopic | null;
  /** true - человека нет за компьютером, null - неизвестно. */
  away(): boolean | null;
  /** Вкладка перед человеком: окно в фокусе. */
  focused(): number | null;
  /** Окно сессии Cyborg перед человеком: уведомление лишнее. */
  watched(): boolean;
  notify(title: string, body: string): void;
  onView(view: CyborgView): void;
  onData(output: CyborgOutput): void;
  now?(): number;
}

/** Где человек дал поручение и ждёт его итога. */
export type Asker = 'topic' | 'window';

/** Чем начат ход; errand - среди вкладок есть порученные человеком, done - закончившие порученное. */
export type Origin = { by: 'topic'; replyTo?: number } | { by: 'window' } | { by: 'self'; tabs: number[]; errand?: Asker; done?: number[] };

export interface Turn {
  origin: Origin;
  actions: number;
  /** Об отказе по пределу в этом ходе человеку уже сказано. */
  refused?: boolean;
}
