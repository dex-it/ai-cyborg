// Поставка приложения: плагины бандла из репозитория cyborg-plugins. Какой бандл - app.config.json, поле `bundle`.

import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export const readJson = (file) => JSON.parse(readFileSync(file, 'utf8'));

function run(args, cwd) {
  const result = spawnSync(process.execPath, args, { cwd, stdio: 'inherit' });
  if (result.status !== 0) throw new Error(`команда завершилась с кодом ${String(result.status)}: node ${args.join(' ')}`);
}

/**
 * Кладёт поставку в `out` и отдаёт её состав. Источник - распакованный бандл из выпуска (`bundleDir`: bundle.json и delivery/)
 * или клон cyborg-plugins (`pluginsRepo`, с `npm ci` и `harness:link`).
 */
export function buildDelivery({ config, out, bundleDir, pluginsRepo }) {
  const work = mkdtempSync(join(tmpdir(), 'cyborg-app-bundle-'));
  try {
    let dir = bundleDir;
    if (dir === undefined) {
      if (!existsSync(join(pluginsRepo, 'scripts', 'bundle.ts'))) throw new Error(`${pluginsRepo} не похож на клон cyborg-plugins: задайте CYBORG_PLUGINS_DIR или CYBORG_BUNDLE_DIR`);
      run([join(pluginsRepo, 'scripts', 'bundle.ts'), config.bundle, '--out', work], pluginsRepo);
      dir = join(work, config.bundle);
    }
    const bundle = readJson(join(dir, 'bundle.json'));
    if (bundle.id !== config.bundle) throw new Error(`в ${dir} бандл ${bundle.id}, а app.config.json называет ${config.bundle}`);
    cpSync(join(dir, 'delivery'), out, { recursive: true });
    return { id: bundle.id, version: bundle.version, enabled: bundle.enabled };
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}
