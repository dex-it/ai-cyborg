export type TelegramContent = 'tail' | 'reason';
export type TelegramWhen = 'away' | 'always';

export interface TelegramSettings {
  /** tail - причина и конец ответа, reason - только причина. */
  content: TelegramContent;
  when: TelegramWhen;
}

export const TELEGRAM_DEFAULTS: TelegramSettings = { content: 'tail', when: 'away' };

export type TelegramStateKind = 'none' | 'off' | 'unbound' | 'working' | 'offline' | 'busy-window' | 'busy-program' | 'blocked' | 'refused';

export interface TelegramState {
  kind: TelegramStateKind;
  /** Причина у offline и refused, имя воркспейса у busy-window. */
  detail?: string;
}

/** Длиннее голосовое не распознаётся. */
export const VOICE_MAX_S = 300;

export type SpeechAction = 'install' | 'cancel' | 'remove';

export interface SpeechView {
  state: 'absent' | 'loading' | 'ready';
  /** Сколько осталось скачать. */
  bytes: number;
  percent?: number;
  problem?: string;
}

export interface TelegramView {
  /** Распознавание голосовых на этом компьютере. */
  speech: SpeechView;
  /** null - системное хранилище секретов есть; иначе почему токен сохранить нельзя. */
  storageProblem: string | null;
  bot: { name: string; username: string } | null;
  owner: { name: string; id: number } | null;
  enabled: boolean;
  settings: TelegramSettings;
  state: TelegramState;
  code: { value: string; until: number } | null;
  droppedToday: number;
  /** false - система не сообщает о простое: действует «Сразу». */
  idleKnown: boolean;
  /** Файл настроек не читается: бот ничего не исполняет. */
  configProblem: string | null;
}

export function stateText(state: TelegramState): string {
  switch (state.kind) {
    case 'none':
      return 'не подключён';
    case 'off':
      return 'выключен';
    case 'unbound':
      return 'ждёт привязки';
    case 'working':
      return 'работает';
    case 'offline':
      return `нет связи${state.detail ? `: ${state.detail}` : ''}`;
    case 'busy-window':
      return `занят другим окном Cyborg${state.detail ? `: ${state.detail}` : ''}`;
    case 'busy-program':
      return 'занят другой программой';
    case 'blocked':
      return 'бот заблокирован в Telegram';
    case 'refused':
      return state.detail ?? 'бот не запущен';
  }
}

export function speechText({ state, bytes, percent, problem }: SpeechView): string {
  if (state === 'loading') return `Скачивается: ${percent ?? 0}%`;
  if (state === 'ready') return 'Распознавание установлено: говори боту голосовыми, как пишешь текстом.';
  const size = bytes ? `Скачать нужно ${Math.max(1, Math.round(bytes / 1_000_000))} МБ.` : '';
  return [problem ? `${problem[0].toUpperCase()}${problem.slice(1)}.` : 'Распознавание не установлено.', size].filter(Boolean).join(' ');
}
