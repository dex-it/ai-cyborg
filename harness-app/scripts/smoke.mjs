// Проверка окна: приложение из dist открывается, все плагины поставки активны, журнал без отказов, виды отрисованы,
// пункты плагинов дошли до меню, модальное окно плагина показывается слоем окна. Нужен дисплей (на Linux xvfb-run).
// Запуск после `npm run build`: node scripts/smoke.mjs [--no-sandbox] [--shot=<файл.png>]

import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { runApp, waitFor } from './lib/app-run.mjs';
import { journalClean, pluginsActive } from './lib/checks.mjs';
import { readJson } from './lib/delivery.mjs';

const app = resolve(import.meta.dirname, '..');
const dist = join(app, 'dist');
const noSandbox = process.argv.includes('--no-sandbox');
const shot = process.argv.find((a) => a.startsWith('--shot='))?.slice('--shot='.length);
const { enabled } = readJson(join(dist, 'bundle.json'));
const log = (text) => console.log(`smoke: ${text}`);

const stderr = await runApp({
  executable: createRequire(import.meta.url)('electron'),
  args: [dist],
  flags: noSandbox ? ['--no-sandbox'] : [],
  scenario: async ({ page, targets, connect, stderr }) => {
    const current = await pluginsActive(page, enabled);
    log(`плагинов активно: ${current.plugins.length} (${current.plugins.map((p) => p.id).join(', ')})`);
    assert.deepEqual(current.problems, [], 'есть то, что не дошло до ядра');

    // Каждый вид раскладки, кроме модальных, стоит фреймом и что-то нарисовал.
    const views = current.layout.filter((e) => e.kind === 'view' && e.area !== 'modal');
    await waitFor('фреймы всех видов', async () => (await page.evaluate("document.querySelectorAll('#shell .view iframe').length")) === views.length);
    for (const view of views) {
      await waitFor(`вид ${view.pluginId}/${view.name} отрисован`, async () => {
        const target = (await targets()).find((t) => t.type === 'iframe' && t.url === view.url);
        if (!target) return false;
        const frame = await connect(target.webSocketDebuggerUrl);
        try {
          return await frame.evaluate("document.body !== null && document.body.querySelectorAll('*').length > 1");
        } finally {
          frame.close();
        }
      });
    }
    log(`видов отрисовано: ${views.length}`);

    await waitFor('пункты плагинов в меню', () => /\[app\] меню: .*Проект: Новый проект….*Поиск: Найти файл….*Расширения: Расширения Claude Code: магазины….*Кнопки: Кнопки…/.test(stderr()));
    log(stderr().split('\n').filter((l) => l.startsWith('[app] меню:')).at(-1));

    // Модальное окно плагина: слой окна поверх всего, оболочка под ним недоступна.
    // Команда ждёт закрытия своего окна: ответ не ждём.
    await page.evaluate("void window.cyborgApp.runCommand('projects.new')");
    await waitFor('модальное окно плагина', () => page.evaluate("document.querySelector('dialog.layer-modal[open] iframe') !== null && document.getElementById('shell').inert"));
    if (shot) await screenshot(page, shot.replace(/\.png$/, '-modal.png'));
    await page.evaluate("document.querySelector('dialog.layer-modal .layer-modal-close').click()");
    await waitFor('модальное окно закрыто', () => page.evaluate("document.querySelector('dialog.layer-modal') === null && !document.getElementById('shell').inert"));
    log('модальное окно плагина показано и закрыто');

    await page.evaluate("document.getElementById('plugins-open').click()");
    assert.equal(await page.evaluate("document.querySelectorAll('#plugins-list [data-state=active]').length"), enabled.length, 'окно «Плагины»');
    await page.evaluate("document.getElementById('plugins-close').click()");
    if (shot) await screenshot(page, shot);

    assert.deepEqual(page.events.filter((e) => e.method === 'Runtime.exceptionThrown').map((e) => e.params.exceptionDetails.exception?.description), [], 'ошибки окна');
  },
});
journalClean(stderr);
log('ПРОЙДЕНО');

async function screenshot(page, file) {
  const { data } = await page.send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(file, Buffer.from(data, 'base64'));
  log(`снимок: ${file}`);
}
