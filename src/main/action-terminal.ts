import fs from 'node:fs';
import path from 'node:path';
import { shQuote } from '../shared/shell-quote';
import { composeEnv, type Overlay } from './child-env';
import { ENV_FILE_TTL_MS, ownEnvDirs, writeEnvFile } from './run-file';
import { MAC_SCRIPT, RUN_SCRIPT, terminalLaunch, type IsExec, type RunLaunch, type TerminalLaunch } from './run-terminal';
import { INHERITED_SESSION_VARS } from './sessions';

/** Файл запуска macOS убирает себя и свой каталог до RUN_SCRIPT: в нём лежат значения подстановок. */
export function macLaunchText(envFile: string, dir: string, argv: readonly string[]): string {
  const words = [RUN_SCRIPT, 'cyborg-run', envFile, dir, ...argv].map(shQuote).join(' ');
  return `rm -f -- "$0"; rmdir -- "\${0%/*}" 2>/dev/null\nexec /bin/sh -c ${words}\n`;
}

/** На macOS osascript получает только путь файла запуска: «quoted form of» с обратной косой чертой логин-оболочка fish разбирает иначе. */
export function actionTerminalLaunch(platform: NodeJS.Platform, env: NodeJS.ProcessEnv, dir: string, argv: string[], isExec: IsExec | undefined, envFile: string, writeLaunchFile: (text: string) => string): TerminalLaunch {
  if (platform === 'linux') return terminalLaunch('linux', env, dir, argv, isExec, envFile);
  if (platform !== 'darwin') return { error: 'Запуск в терминале есть на macOS и Linux' };
  // Отказ логин-оболочке не семейства sh - тот же, что у прежнего пути; пустая команда его обратной косой не задевает.
  const shellRefusal = terminalLaunch('darwin', env, '/', [], isExec, '');
  if ('error' in shellRefusal) return shellRefusal;
  const launchFile = writeLaunchFile(macLaunchText(envFile, dir, argv));
  return { cmd: 'osascript', args: [...MAC_SCRIPT.flatMap((line) => ['-e', line]), '/bin/sh', launchFile] };
}

/** Каталог и префикс те же, что у writeEnvFile: файл запуска убирают таймер, removeOwnEnvFiles и removeOrphanedEnvFiles. */
export function launchFileWriter(base: string): (text: string) => string {
  return (text) => {
    fs.mkdirSync(base, { recursive: true, mode: 0o700 });
    const dir = fs.mkdtempSync(path.join(base, `${process.pid}-`));
    ownEnvDirs.add(dir);
    const remove = (): void => {
      ownEnvDirs.delete(dir);
      fs.rmSync(dir, { recursive: true, force: true });
    };
    const file = path.join(dir, 'launch.sh');
    try {
      fs.writeFileSync(file, text, { flag: 'wx', mode: 0o600 });
    } catch (error) {
      remove();
      throw error;
    }
    setTimeout(remove, ENV_FILE_TTL_MS).unref();
    return file;
  };
}

/** Окружение эмулятора: унаследованное от процесса без маркеров сессии Cyborg, поверх него управляемое (как sessionEnv({})). */
export function emulatorEnv(processEnv: NodeJS.ProcessEnv, overlay: Overlay): Record<string, string> {
  return composeEnv(processEnv, overlay, { unset: INHERITED_SESSION_VARS });
}

export interface ActionTerminalDeps {
  processEnv: NodeJS.ProcessEnv;
  platform: NodeJS.Platform;
  managed: { overlay(): Overlay; ready(): Promise<void> };
  runEnvDir: string;
  launch: RunLaunch;
  isExec?: IsExec;
}

/** Порт terminal раннера: окно терминала с argv в каталоге dir. */
export function actionTerminalPort(deps: ActionTerminalDeps): (argv: string[], dir: string) => Promise<{ error?: string }> {
  return async (argv, dir) => {
    await deps.managed.ready();
    const overlay = deps.managed.overlay();
    // SHELL выбирает унаследованное окружение, а не «Окружение» (withLoginShell).
    const { SHELL: _managed, ...rest } = composeEnv(deps.processEnv, overlay);
    const env = deps.processEnv.SHELL ? { ...rest, SHELL: deps.processEnv.SHELL } : rest;
    const envFile = writeEnvFile(overlay, deps.runEnvDir);
    const launch = actionTerminalLaunch(deps.platform, env, dir, argv, deps.isExec, envFile?.file ?? '', launchFileWriter(deps.runEnvDir));
    if ('error' in launch) {
      envFile?.remove();
      return launch;
    }
    const result = await deps.launch(launch.cmd, launch.args, { cwd: dir, env: emulatorEnv(deps.processEnv, overlay) });
    if (result.error) envFile?.remove();
    return result;
  };
}
