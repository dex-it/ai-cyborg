// Текст вопроса о закрытии и выходе (FR-5006): называет идущие сессии, а не процессы плагинов.

export interface LiveWork {
  /** Идущие сессии: отвечает плагин `sessions`; не ответил - 0. */
  readonly sessions: number;
  /** Живые процессы плагинов, сессии среди них. */
  readonly processes: number;
}

export function liveDetail({ sessions, processes }: LiveWork): string {
  const others = Math.max(0, processes - sessions);
  const lines = [
    ...(sessions > 0 ? [`Работающих сессий: ${String(sessions)}.`] : []),
    ...(others > 0 ? [`${sessions > 0 ? 'Других' : 'Работающих'} процессов плагинов: ${String(others)}.`] : []),
  ];
  return [...lines, 'Они будут завершены.'].join(' ');
}
