// Файлы воркспейса и фильтры окон выбора - те же, что у приложения в корне репозитория (ADR-0014): новые воркспейсы
// получают `.cyws`, прежние `.json` по-прежнему открываются, пункта «все файлы» нет.

import path from 'node:path';

export const WORKSPACE_EXT = '.cyws';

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
