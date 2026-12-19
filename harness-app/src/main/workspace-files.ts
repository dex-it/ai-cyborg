// Файлы воркспейса и фильтры окон выбора - те же, что у приложения в корне репозитория (ADR-0014): новые воркспейсы
// получают `.cyws`, прежние `.json` по-прежнему открываются, пункта «все файлы» нет.

import fs from 'node:fs';
import path from 'node:path';
import { RecentWorkspaces } from '@cyborg-harness/core';

export const WORKSPACE_EXT = '.cyws';
const PREVIOUS_EXT = '.cyborg.json';

const CURRENT = { name: 'Воркспейс Cyborg (*.cyws)', extensions: ['cyws'] };

/** «Открыть…»: новое расширение первым и по умолчанию, прежнее вторым. */
export const OPEN_FILTERS = [CURRENT, { name: 'Прежний воркспейс (*.json)', extensions: ['json'] }];

/** «Создать…»: только `.cyws`. */
export const CREATE_FILTERS = [CURRENT];

export const defaultWorkspaceFile = (home: string): string => path.join(home, `workspace${WORKSPACE_EXT}`);

/** Причина, по которой такой файл создавать нельзя. Окно сохранения GTK расширение фильтра само не дописывает. */
export function newWorkspaceProblem(file: string): string | undefined {
  return path.extname(file).toLowerCase() === WORKSPACE_EXT ? undefined : `Файл воркспейса должен иметь расширение ${WORKSPACE_EXT}`;
}

/** Формат и замок приложения из корня другие: открытый здесь файл оно держало бы одновременно с ядром и стёрло бы его настройки. */
export function foreignWorkspaceProblem(file: string): string | undefined {
  let doc: unknown;
  try {
    doc = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    // Нет файла или он не разобран: об этом скажет ядро.
    return undefined;
  }
  if (typeof doc !== 'object' || doc === null || !Array.isArray((doc as { projects?: unknown }).projects)) return undefined;
  return `«${path.basename(file)}» - воркспейс прежнего Cyborg. Это приложение его не читает, проекты из него не переносятся. Создайте новый воркспейс или откройте другой файл.`;
}

/** Воркспейс запуска без аргументов; `undefined` - окно без воркспейса: файл по умолчанию занят прежним Cyborg. */
export function startupWorkspace(recent: readonly string[], userData: string, home: string): string | undefined {
  // Прежняя сборка заводила первый воркспейс в каталоге данных.
  const previous = path.join(userData, `workspace${PREVIOUS_EXT}`);
  const candidates = [...recent, ...(fs.existsSync(previous) ? [previous] : []), defaultWorkspaceFile(home)];
  return candidates.find((file) => foreignWorkspaceProblem(file) === undefined);
}

/** Ядро начинает заголовок с имени файла воркспейса; под замком экрана имени в нём нет. */
export function windowTitle(title: string, file: string | undefined): string {
  if (file === undefined) return title;
  const base = path.basename(file);
  const ext = [WORKSPACE_EXT, PREVIOUS_EXT].find((e) => base.toLowerCase().endsWith(e) && base.length > e.length) ?? path.extname(base);
  return title.startsWith(`${base} - `) ? base.slice(0, base.length - ext.length) + title.slice(base.length) : title;
}

/** `restarts` открывает по пути только файл из «Недавних»; выбранный держится в памяти, чтобы отказ не менял следующий запуск. */
export class OpenableWorkspaces extends RecentWorkspaces {
  readonly #picked = new Set<string>();

  pick(file: string): string {
    const real = fs.realpathSync(file);
    this.#picked.add(real);
    return real;
  }

  override list(): string[] {
    return [...super.list(), ...this.#picked];
  }
}
