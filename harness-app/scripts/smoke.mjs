// Проверка окна: приложение из dist открывается, все плагины поставки активны, журнал без отказов, виды отрисованы,
// пункты плагинов дошли до меню, модальное окно плагина показывается слоем окна, клавиши ходят по вкладкам, бросок файла
// вне зон отклонён. Второй запуск - с проектом и живой сессией подставного claude: шрифт терминала и выход по SIGTERM.
// Нужен дисплей (на Linux xvfb-run).
// Запуск после `npm run build`: node scripts/smoke.mjs [--no-sandbox] [--shot=<файл.png>]

import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';
import { runApp, waitFor } from './lib/app-run.mjs';
import { journalClean, pluginsActive } from './lib/checks.mjs';
import { readJson } from './lib/delivery.mjs';
import { seedProject } from './lib/seed-project.mjs';

const app = resolve(import.meta.dirname, '..');
const dist = join(app, 'dist');
const noSandbox = process.argv.includes('--no-sandbox');
/** Выражение: перетаскиваемый файл над документом отменён (курсор «нельзя»). */
const DROP_REFUSED = `(() => {
  const data = new DataTransfer();
  data.items.add(new File([''], 'a.txt'));
  const event = new DragEvent('dragover', { dataTransfer: data, bubbles: true, cancelable: true });
  document.body.dispatchEvent(event);
  return event.defaultPrevented;
})()`;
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

    await tabKeys(page);
    log('стрелки по боковым вкладкам двигают фокус, Enter выбирает');

    // Бросок файла вне зон: сторож preload отменяет событие и в окне, и в кадре вида.
    assert.equal(await page.evaluate(DROP_REFUSED), true, 'файл над окном не отклонён');
    const sessions = views.find((v) => v.pluginId === 'sessions');
    const inSessions = await frameOf(targets, connect, sessions.url);
    try {
      assert.equal(await inSessions.evaluate(DROP_REFUSED), true, 'файл над видом не отклонён');
    } finally {
      inSessions.close();
    }
    log('бросок файла вне зон отклонён');

    await page.evaluate("document.getElementById('plugins-open').click()");
    assert.equal(await page.evaluate("document.querySelectorAll('#plugins-list [data-state=active]').length"), enabled.length, 'окно «Плагины»');
    await page.evaluate("document.getElementById('plugins-close').click()");
    if (shot) await screenshot(page, shot);

    assert.deepEqual(page.events.filter((e) => e.method === 'Runtime.exceptionThrown').map((e) => e.params.exceptionDetails.exception?.description), [], 'ошибки окна');
  },
});
journalClean(stderr);

// Подставные claude и $SHELL - те же, что у smoke приложения в корне.
const fakeBin = resolve(app, '..', 'fixtures', 'fake-bin');
let sessionPid;
const live = await runApp({
  executable: createRequire(import.meta.url)('electron'),
  args: [dist],
  flags: noSandbox ? ['--no-sandbox'] : [],
  env: { PATH: `${fakeBin}:${process.env.PATH}`, SHELL: join(fakeBin, 'shell') },
  prepare: (userData, home) => seedProject(userData, home, enabled),
  scenario: async ({ page, targets, connect }) => {
    const current = await pluginsActive(page, enabled);
    const view = current.layout.find((e) => e.pluginId === 'sessions' && e.kind === 'view' && e.area !== 'modal');
    const frame = await frameOf(targets, connect, view.url);
    try {
      await waitFor('вид сессий отрисован', () => frame.evaluate("document.querySelector('#new') !== null"));
      await page.evaluate("void window.cyborgApp.runCommand('sessions.new-request')");
      const running = await waitFor('идущая сессия', async () => (await page.evaluate("window.cyborgApp.runCommand('sessions.running')")).value?.[0]);
      sessionPid = running.pid;
      await waitFor('терминал сессии', () => frame.evaluate("/fake-claude\\s+ready/.test(document.querySelector('.xterm-rows')?.textContent ?? '')"));
      log('сессия подставного claude идёт, вывод в терминале');

      const fontSize = () => frame.evaluate("getComputedStyle(document.querySelector('.xterm-rows')).fontSize");
      assert.equal(await fontSize(), '13px', 'шрифт терминала по умолчанию');
      // Колесо с клавишей команд: на macOS Cmd, иначе Ctrl.
      await frame.evaluate(`document.querySelector('.term-host').dispatchEvent(new WheelEvent('wheel', { deltaY: -100, ${process.platform === 'darwin' ? 'metaKey' : 'ctrlKey'}: true, bubbles: true, cancelable: true }))`);
      await waitFor('шрифт крупнее', async () => (await fontSize()) === '14px');
      await page.evaluate("void window.cyborgApp.runCommand('sessions.font-reset')");
      await waitFor('шрифт сброшен', async () => (await fontSize()) === '13px');
      log('размер шрифта терминала меняется колесом и сбрасывается');
    } finally {
      frame.close();
    }
  },
});
journalClean(live);
// Приложение уже вышло по SIGTERM при живой сессии (runApp), и спрашивать было некого: её процесс тоже должен уйти.
assert.ok(Number.isInteger(sessionPid), 'у сессии нет pid');
await waitFor(`процесс сессии ${sessionPid} завершён`, () => !alive(sessionPid), 10_000);
log('SIGTERM при живой сессии: приложение вышло, процесс сессии завершён');
log('ПРОЙДЕНО');

function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function frameOf(targets, connect, url) {
  const target = await waitFor(`кадр ${url}`, async () => (await targets()).find((t) => t.type === 'iframe' && t.url === url));
  return connect(target.webSocketDebuggerUrl);
}

/** Стрелка двигает только фокус, выбор меняет Enter (FR-10008). */
async function tabKeys(page) {
  const state = () => page.evaluate("[document.activeElement?.dataset.key, document.querySelector('#side-tabs [aria-selected=true]')?.dataset.key]");
  const press = async (key, code, text) => {
    const event = { key, code: key, windowsVirtualKeyCode: code };
    await page.send('Input.dispatchKeyEvent', text === undefined ? { type: 'rawKeyDown', ...event } : { type: 'keyDown', text, ...event });
    await page.send('Input.dispatchKeyEvent', { type: 'keyUp', ...event });
  };
  await page.evaluate("document.querySelector('#side-tabs [aria-selected=true]').focus()");
  const [start, selected] = await state();
  assert.equal(start, selected);
  await press('ArrowRight', 39);
  const [moved, kept] = await state();
  assert.notEqual(moved, start, 'фокус не ушёл на соседнюю вкладку');
  assert.equal(kept, selected, 'стрелка выбрала вкладку');
  await press('Enter', 13, '\r');
  await waitFor('Enter выбрал вкладку', async () => (await state())[1] === moved);
}

async function screenshot(page, file) {
  const { data } = await page.send('Page.captureScreenshot', { format: 'png' });
  writeFileSync(file, Buffer.from(data, 'base64'));
  log(`снимок: ${file}`);
}
