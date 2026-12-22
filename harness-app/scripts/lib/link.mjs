// Пакеты ядра ещё не в реестре npm: в node_modules кладутся ссылки на собранный клон cyborg-harness
// (`npm ci && npm run build:packages` в нём). Имена - `harnessPackages` в package.json; после публикации они станут обычными зависимостями.
// В dependencies их не пишем: npm пошёл бы за неопубликованным именем в общий реестр.

import { existsSync, mkdirSync, rmSync, symlinkSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { readJson } from './delivery.mjs';

const SOURCES = { '@cyborg-harness/contracts': 'contracts', '@cyborg-harness/core': 'core', '@cyborg-harness/electron': 'electron', 'cyborg-plugin': join('tools', 'cyborg-plugin') };

export function linkHarness(app, harness) {
  for (const name of readJson(join(app, 'package.json')).harnessPackages) {
    const target = join(harness, SOURCES[name]);
    if (!existsSync(join(target, 'dist'))) throw new Error(`${target} не собран: задайте CYBORG_HARNESS_DIR и выполните в клоне ядра npm ci && npm run build:packages`);
    const link = join(app, 'node_modules', name);
    mkdirSync(dirname(link), { recursive: true });
    rmSync(link, { recursive: true, force: true });
    symlinkSync(target, link, 'dir');
  }
}
