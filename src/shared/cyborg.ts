export const CYBORG_MODELS = ['sonnet', 'opus', 'haiku', 'fable'] as const;
export type CyborgModel = (typeof CYBORG_MODELS)[number];
export const CYBORG_MODEL_NAMES: Record<CyborgModel, string> = { sonnet: 'Sonnet', opus: 'Opus', haiku: 'Haiku', fable: 'Fable' };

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
  /** Проект, с которым работает человек. */
  project?: string;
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

/** Вкладка «Cyborg» полосы сессий и раздел настроек: состояние, выбор человека и число карточек, содержания разговора в них нет. */
export interface CyborgTab {
  level: 'off' | 'rest' | 'ready' | 'busy' | 'attention' | 'bad';
  state: string;
  cards: number;
  enabled: boolean;
  model: CyborgModel;
}

/** null - воркспейс не открыт, вкладки нет. */
export function cyborgTab(view: CyborgView): CyborgTab | null {
  if (!view.workspace) return null;
  const { phase, detail, cards, enabled, model } = view;
  const level: CyborgTab['level'] =
    phase === 'off' ? 'off'
    : phase === 'stopped' ? 'bad'
    : cards.length || phase === 'asking' || (phase === 'starting' && detail) ? 'attention'
    : phase === 'idle' ? 'rest'
    : phase === 'waiting' ? 'ready'
    : 'busy';
  return { level, state: [phaseText(view), cards.length ? `ждут подтверждения: ${cards.length}` : ''].filter(Boolean).join('; '), cards: cards.length, enabled, model };
}

export const actionText = (action: CyborgAction): string =>
  [action.what, action.origin, action.reason ? `причина: ${action.reason}` : ''].filter(Boolean).join(' - ');
