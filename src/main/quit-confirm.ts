export type QuitQuestion = { message: string; detail: string; buttons: string[]; defaultId: number; cancelId: number };

/** Вопрос перед закрытием окна, выходом и сменой воркспейса: null - спрашивать не о чем. Фоновые команды названы числом (ST-22005 AC-8). */
export function endSessionsQuestion(counts: { sessions: number; jobs: number }, button: string, detail: string): QuitQuestion | null {
  const lines = [
    ...(counts.sessions > 0 ? [`Работающих сессий Claude Code: ${counts.sessions}`] : []),
    ...(counts.jobs > 0 ? [`Фоновых команд: ${counts.jobs}`] : []),
  ];
  if (!lines.length) return null;
  return { message: lines.join('\n'), detail, buttons: [button, 'Отмена'], defaultId: 1, cancelId: 1 };
}

export interface EndDeps {
  unsavedEdits(): number;
  sessions(): number;
  jobs(): number;
  /** Окно вопроса (showMessageBoxSync): номер нажатой кнопки. */
  ask(question: QuitQuestion): number;
}

/** Закрытие окна, выход и смена воркспейса: сначала несохранённая правка, затем сессии и фоновые команды. true - можно завершать. */
export function confirmEnd(deps: EndDeps, button = 'Закрыть', detail = 'При закрытии окна они будут завершены.'): boolean {
  const unsaved = deps.unsavedEdits();
  if (unsaved) {
    const discard = deps.ask({ buttons: [button, 'Отмена'], defaultId: 1, cancelId: 1, message: `Файлов с несохранённой правкой: ${unsaved}`, detail: 'Правка будет потеряна.' });
    if (discard !== 0) return false;
  }
  const question = endSessionsQuestion({ sessions: deps.sessions(), jobs: deps.jobs() }, button, detail);
  if (!question) return true;
  return deps.ask(question) === 0;
}

/** Фоновые команды не переживают Cyborg: группы снимаются на will-quit (туда Electron ведёт SIGINT и SIGTERM) и на exit процесса. */
export function bindJobsTeardown(onWillQuit: (listener: () => void) => unknown, onExit: (listener: () => void) => unknown, jobs: { killAll(): void }): void {
  onWillQuit(() => jobs.killAll());
  onExit(() => jobs.killAll());
}
