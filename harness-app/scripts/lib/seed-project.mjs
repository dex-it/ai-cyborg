// Проект для проверки окна с живой сессией, положенный до запуска: запись - в слое пользователя (репозитории из файла воркспейса
// ядро корнями не принимает без согласия человека), выбранный проект - в состоянии воркспейса.

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/** `home` - домашний каталог прогона с `workspace.cyws`; `enabled` - плагины поставки. Отдаёт репозиторий проекта. */
export function seedProject(userData, home, enabled) {
  const repo = join(home, 'repo');
  mkdirSync(repo);
  execFileSync('git', ['init', '-q', repo]);
  const project = { id: 'p1', name: 'Smoke', description: '', repos: [realpathSync(repo)] };
  writeFileSync(join(userData, 'cyborg.json'), JSON.stringify({ plugins: { enabled }, settings: { projects: { $version: 1, items: [project] } } }));
  // Ключ состояния - `workspaceKey` ядра: начало SHA-256 настоящего пути файла.
  const key = createHash('sha256').update(realpathSync(join(home, 'workspace.cyws'))).digest('hex').slice(0, 16);
  mkdirSync(join(userData, 'state'));
  writeFileSync(join(userData, 'state', `${key}.json`), JSON.stringify({ projects: { $version: 1, lastProjectId: project.id } }));
  return project.repos[0];
}
