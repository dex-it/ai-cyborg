// Приложение, запущенное из Dock, Finder или ярлыка, получает короткий PATH системы, и `gh`, `glab`, `jira` из Homebrew
// или ~/.local/bin не находятся. PATH берётся у login-оболочки пользователя и дополняет свой.

import { execFile } from 'node:child_process';

const MARK = '__CYBORG_PATH__';

/** Оболочка может печатать своё при старте, поэтому значение берётся между метками. */
export function parseShellPath(output: string): string | undefined {
  const parts = output.split(MARK);
  return parts.length >= 3 && parts[1] ? parts[1] : undefined;
}

/** Сначала каталоги оболочки в её порядке, потом то из своих, чего там нет. */
export function mergePath(own: string, shell: string): string {
  return [...new Set([...shell.split(':'), ...own.split(':')].filter(Boolean))].join(':');
}

/** `undefined` - оболочка не ответила: остаётся свой PATH. */
export function readShellPath(shell: string, timeout = 5000): Promise<string | undefined> {
  return new Promise((resolve) => {
    const child = execFile(shell, ['-ilc', `printf '%s%s%s' ${MARK} "$PATH" ${MARK}`], { timeout, killSignal: 'SIGKILL' }, (_error, stdout) => resolve(parseShellPath(String(stdout))));
    // Интерактивная оболочка не должна ждать ввода.
    child.stdin?.end();
  });
}
