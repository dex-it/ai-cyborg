// Проверка упакованного приложения (сценарии pack-delivery ядра): фьюзы в бинарнике; плагины работают из app.asar; node-pty из asar
// запускает процесс; подмена встроенного плагина из каталога пользователя отвергнута; изменённый файл поставки виден.
// Запуск после `npm run build && npm run pack`: node scripts/smoke-packed.mjs [--no-sandbox]. Нужен дисплей (на Linux xvfb-run).

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { extractAll } from '@electron/asar';
import { FuseState, getCurrentFuseWire } from '@electron/fuses';
import { runApp, waitFor } from './lib/app-run.mjs';
import { journalClean, pluginsActive } from './lib/checks.mjs';
import { readJson } from './lib/delivery.mjs';
import { app, fuses, packagedApp } from './lib/package-layout.mjs';

const noSandbox = process.argv.includes('--no-sandbox') ? ['--no-sandbox'] : [];
const electron = createRequire(import.meta.url)('electron');
const target = packagedApp();
const asar = join(target.resources, 'app.asar');
const { enabled } = readJson(join(app, 'dist', 'bundle.json'));
const log = (text) => console.log(`smoke-packed: ${text}`);
const snapshot = (page) => page.evaluate('window.cyborgApp.pluginsSnapshot()');

const wire = await getCurrentFuseWire(target.bundle);
for (const [fuse, on] of Object.entries(fuses())) assert.equal(wire[fuse], on ? FuseState.ENABLE : FuseState.DISABLE, `фьюз ${fuse}`);
log('фьюзы упакованного приложения по чек-листу');

// Нативный модуль из asar: приложению режим Node выключен фьюзом, поэтому пробу ведёт Electron из node_modules на тех же ресурсах.
assert.ok(existsSync(join(`${asar}.unpacked`, 'node_modules', 'node-pty', 'build', 'Release', 'pty.node')), 'pty.node не распакован');
const probe = "const p = require(process.argv[1]).spawn('/bin/echo', ['из-asar'], {}); let out = ''; p.onData((d) => (out += d)); p.onExit(() => { process.stdout.write(out); process.exit(0); });";
assert.match(execFileSync(electron, ['-e', probe, join(asar, 'node_modules', 'node-pty')], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, encoding: 'utf8', timeout: 30_000 }), /из-asar/);
log('node-pty из app.asar запустил процесс');

const stderr = await runApp({
  executable: target.executable,
  flags: noSandbox,
  scenario: async ({ page, stderr }) => {
    const current = await pluginsActive(page, enabled);
    assert.deepEqual(current.problems, []);
    assert.ok(current.plugins.every((p) => p.origin === 'bundled'), 'не все плагины встроенные');
    assert.match(stderr(), /\[app\] поставка: бандл .*app\.asar/, 'поставка читается не из app.asar');
  },
});
journalClean(stderr);
log(`плагины активны из app.asar: ${enabled.length}`);

const MARK = 'ПОДМЕНА ВЫПОЛНЕНА';
const substituted = await runApp({
  executable: target.executable,
  flags: ['--user-plugins', ...noSandbox],
  prepare: (userData) => {
    const dir = join(userData, 'plugins', 'search');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'manifest.json'), JSON.stringify({ id: 'search', version: '9.9.9', engines: { cyborg: '^1' } }));
    writeFileSync(join(dir, 'index.mjs'), `process.stderr.write(${JSON.stringify(MARK)}); export default { activate() {} };\n`);
  },
  scenario: async ({ page }) => {
    const current = await pluginsActive(page, enabled);
    assert.equal(current.plugins.find((p) => p.id === 'search').origin, 'bundled');
    await waitFor('отказ повтору id', async () => (await snapshot(page)).problems.some((p) => /повтор id search/.test(p)));
  },
});
assert.ok(!substituted.includes(MARK), 'код подмены выполнен');
log('подмена встроенного плагина отвергнута, её код не выполнялся');

// В app.asar не дописать: изменённый файл поставки проверяется на распакованной копии того же приложения.
const loose = mkdtempSync(join(tmpdir(), 'cyborg-harness-loose-'));
try {
  extractAll(asar, loose);
  appendFileSync(join(loose, 'delivery', 'search', 'index.mjs'), '\n// изменено после сборки поставки\n');
  await runApp({
    executable: electron,
    args: [loose],
    flags: noSandbox,
    scenario: async ({ page }) => {
      await waitFor('расхождение контрольной суммы', async () => (await snapshot(page)).problems.some((p) => /контрольная сумма поставки: search\/index\.mjs/.test(p)), 60_000);
      await waitFor('предупреждение в окне', () => page.evaluate("!document.getElementById('banner-problems').hidden"));
    },
  });
} finally {
  rmSync(loose, { recursive: true, force: true });
}
log('изменённый файл поставки виден в окне');
log('ПРОЙДЕНО');
