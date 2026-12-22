// Поставка приложения: плагины бандла из репозитория cyborg-plugins. Какой бандл - app.config.json, поле `bundle`.
// `extra.<бандл>` - плагины сверх бандла, пока нужного бандла нет: у другого бандла своих добавок нет, поэтому
// переход на `ai-cyborg` - замена одного имени.

import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export const readJson = (file) => JSON.parse(readFileSync(file, 'utf8'));

export const extraPlugins = (config) => config.extra?.[config.bundle] ?? [];

/** Каталог плагина по id: раскладка cyborg-plugins - `plugins/<категория>/<id>`. */
export function pluginDir(pluginsRepo, id) {
  const root = join(pluginsRepo, 'plugins');
  for (const category of readdirSync(root, { withFileTypes: true })) {
    if (category.isDirectory() && existsSync(join(root, category.name, id, 'manifest.json'))) return join(root, category.name, id);
  }
  throw new Error(`плагина ${id} нет в ${root}`);
}

function run(args, cwd) {
  const result = spawnSync(process.execPath, args, { cwd, stdio: 'inherit' });
  if (result.status !== 0) throw new Error(`команда завершилась с кодом ${String(result.status)}: node ${args.join(' ')}`);
}

/**
 * Кладёт поставку в `out` и отдаёт её состав. Источник - распакованный бандл из выпуска (`bundleDir`: bundle.json и delivery/)
 * или клон cyborg-plugins (`pluginsRepo`, с `npm ci` и `harness:link`).
 */
export function buildDelivery({ config, out, bundleDir, pluginsRepo }) {
  const extra = extraPlugins(config);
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
    const added = extra.filter((id) => !bundle.enabled.includes(id));
    if (added.length === 0) {
      cpSync(join(dir, 'delivery'), out, { recursive: true });
    } else {
      if (bundleDir !== undefined) throw new Error(`готовый бандл не дополнить плагинами ${added.join(', ')}: соберите из клона cyborg-plugins (CYBORG_PLUGINS_DIR)`);
      const dirs = [...bundle.enabled, ...added].map((id) => pluginDir(pluginsRepo, id));
      run([join(pluginsRepo, 'node_modules', 'cyborg-plugin', 'dist', 'src', 'cli-bin.js'), 'delivery', ...dirs, '--out', out, '--declarations-package', '@cyborg-plugins/contracts'], pluginsRepo);
    }
    return { id: bundle.id, version: bundle.version, enabled: [...bundle.enabled, ...added] };
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}
