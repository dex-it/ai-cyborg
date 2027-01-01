export const CYBORG_MODELS = ['sonnet', 'opus', 'haiku', 'fable'] as const;
export type CyborgModel = (typeof CYBORG_MODELS)[number];

/** idle - включена, процесса ещё нет; stopped - не работает, причина в detail. */
export type CyborgPhase = 'off' | 'idle' | 'checking' | 'starting' | 'waiting' | 'working' | 'asking' | 'stopped';

export type CyborgOutcome = 'done' | 'failed' | 'declined';

/** Строка действия: её составляет Cyborg по исполненному вызову, а не модель. */
export interface CyborgAction {
  at: number;
  what: string;
  outcome: CyborgOutcome;
  /** «по вашему сообщению» либо «сама, после события CCn». */
  origin: string;
  /** Причина словами модели: только у хода, начатого самой сессией. */
  reason?: string;
  /** Задание или сообщение дословно. */
  text?: string;
}

/** Карточка подтверждения: действие исполняет Cyborg по нажатию. */
export interface CyborgCard {
  id: string;
  title: string;
  lines: string[];
  reason?: string;
  text?: string;
  yes: string;
  no: string;
  until: number;
}

export interface CyborgView {
  /** Имя открытого воркспейса; null - его нет, включать нечего. */
  workspace: string | null;
  enabled: boolean;
  model: CyborgModel;
  phase: CyborgPhase;
  detail?: string;
  actions: CyborgAction[];
  cards: CyborgCard[];
}

const PHASES: Record<CyborgPhase, string> = {
  off: 'выключена',
  idle: 'не запущена: запустится по первому сообщению',
  checking: 'проверяю набор инструментов',
  starting: 'запускается',
  waiting: 'ждёт сообщения',
  working: 'работает',
  asking: 'стоит на вопросе Claude Code',
  stopped: 'остановлена',
};

export const phaseText = ({ phase, detail }: Pick<CyborgView, 'phase' | 'detail'>): string => `${PHASES[phase]}${detail ? `: ${detail}` : ''}`;

export const actionText = (action: CyborgAction): string =>
  [action.what, action.origin, action.reason ? `причина: ${action.reason}` : ''].filter(Boolean).join(' - ');
