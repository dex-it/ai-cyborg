// Приложение, запущенное из терминала сессии агента (`./cyborg` внутри claude), унаследовало бы её метки: сессии claude
// стали бы дочерними и не писали бы транскрипт. Список - тот же, что у приложения в корне (`PARENT_SESSION_VARS`).
// Остальные `CLAUDE_CODE_*` (провайдер, токен) задаёт человек, они остаются.

export const PARENT_SESSION_VARS = [
  'CLAUDECODE',
  'CLAUDE_CODE_CHILD_SESSION',
  'CLAUDE_CODE_ENTRYPOINT',
  'CLAUDE_CODE_EXECPATH',
  'CLAUDE_CODE_SESSION_ATTENDED',
  'CLAUDE_CODE_SESSION_ID',
  'CLAUDE_CODE_MESSAGING_SOCKET',
  'CLAUDE_CODE_MESSAGING_TOKEN',
  'CLAUDE_EFFORT',
  'CLAUDE_PID',
];

export function dropParentSession(env: Record<string, string | undefined>): void {
  for (const name of PARENT_SESSION_VARS) delete env[name];
}
