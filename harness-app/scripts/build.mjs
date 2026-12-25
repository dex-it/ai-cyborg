// Сборка приложения в dist/: главный процесс, preload, хосты, окно и поставка плагинов (dist/delivery).
// Окружение: CYBORG_HARNESS_DIR - клон ядра (по умолчанию рядом с репозиторием), CYBORG_PLUGINS_DIR - клон cyborg-plugins
// или CYBORG_BUNDLE_DIR - распакованный бандл из выпуска.

import { cpSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { appVersion } from './lib/app-version.mjs';
import { buildDelivery, readJson } from './lib/delivery.mjs';
import { linkHarness } from './lib/link.mjs';

const app = resolve(import.meta.dirname, '..');
const sibling = (name) => resolve(app, '..', '..', name);
const harness = resolve(process.env.CYBORG_HARNESS_DIR ?? sibling('cyborg-harness'));
const dist = join(app, 'dist');
const src = join(app, 'src');

linkHarness(app, harness);
rmSync(dist, { recursive: true, force: true });
mkdirSync(join(dist, 'renderer', 'shell'), { recursive: true });

const common = { bundle: true, sourcemap: true, logLevel: 'warning', absWorkingDir: app };
const node = { ...common, platform: 'node', target: 'node22', external: ['electron', 'node-pty'] };
// import.meta в транспортах ядра нужен только хостам на node:child_process, а приложение держит хосты в utilityProcess.
await build({ ...node, entryPoints: [join(src, 'main', 'main.ts')], outfile: join(dist, 'main.js'), format: 'cjs', logOverride: { 'empty-import-meta': 'silent' } });
await build({ ...node, entryPoints: [join(src, 'main', 'preload.ts')], outfile: join(dist, 'preload.js'), format: 'cjs' });
// ESM, а не cjs: в cjs esbuild заменил бы import() плагина на require.
await build({ ...node, stdin: { contents: "import '@cyborg-harness/electron/host-entry';", resolveDir: app }, outfile: join(dist, 'plugin-host.mjs'), format: 'esm' });
await build({ ...node, stdin: { contents: "import '@cyborg-harness/electron/pty-host-entry';", resolveDir: app }, outfile: join(dist, 'pty-host.js'), format: 'cjs' });
await build({ ...common, platform: 'browser', format: 'iife', target: 'chrome130', entryPoints: [join(src, 'renderer', 'app.ts')], outfile: join(dist, 'renderer', 'app.js') });
for (const file of ['index.html', 'styles.css']) cpSync(join(src, 'renderer', file), join(dist, 'renderer', file));
// Значок Dock при запуске из исходников; у упакованного приложения он свой (pack.mjs).
cpSync(join(app, '..', 'assets', 'icon.png'), join(dist, 'icon.png'));
// Оболочку вида собирает адаптер; приложение кладёт её рядом с окном и отдаёт видам через serveViews.
const shell = dirname(fileURLToPath(import.meta.resolve('@cyborg-harness/electron/shell/shell.js')));
for (const file of ['shell.js', 'shell.js.map', 'shell.css']) cpSync(join(shell, file), join(dist, 'renderer', 'shell', file));

const bundle = buildDelivery({
  config: readJson(join(app, 'app.config.json')),
  out: join(dist, 'delivery'),
  ...(process.env.CYBORG_BUNDLE_DIR ? { bundleDir: resolve(process.env.CYBORG_BUNDLE_DIR) } : { pluginsRepo: resolve(process.env.CYBORG_PLUGINS_DIR ?? sibling('cyborg-plugins')) }),
});
writeFileSync(join(dist, 'bundle.json'), `${JSON.stringify(bundle, null, 2)}\n`);
const { name, productName } = readJson(join(app, 'package.json'));
const version = appVersion(app);
// dist - самостоятельный каталог приложения: `electron dist` и упаковка берут его целиком. Бандлы - cjs, поэтому без "type": "module".
writeFileSync(join(dist, 'package.json'), `${JSON.stringify({ name, productName, version, main: 'main.js' }, null, 2)}\n`);
console.log(`harness-app: dist собран, бандл ${bundle.id} ${bundle.version}, плагинов ${bundle.enabled.length}`);
