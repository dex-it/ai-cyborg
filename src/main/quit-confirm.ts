/** Вопрос перед закрытием окна, выходом и сменой воркспейса: null - спрашивать не о чем. Фоновые команды названы числом (ST-22005 AC-8). */
export function endSessionsQuestion(
  counts: { sessions: number; jobs: number },
  button: string,
  detail: string,
): { message: string; detail: string; buttons: string[]; defaultId: number; cancelId: number } | null {
  const lines = [
    ...(counts.sessions > 0 ? [`Работающих сессий Claude Code: ${counts.sessions}`] : []),
    ...(counts.jobs > 0 ? [`Фоновых команд: ${counts.jobs}`] : []),
  ];
  if (!lines.length) return null;
  return { message: lines.join('\n'), detail, buttons: [button, 'Отмена'], defaultId: 1, cancelId: 1 };
}
