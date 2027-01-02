// Дымовой тест собранного приложения: node scripts/smoke.mjs [аргументы Electron, например --no-sandbox].
// Запускает dist/ в Electron с временным каталогом данных, подставным `claude` и репозиторием-пробой, ведёт интерфейс
// по DevTools Protocol и проверяет: окно, дерево с git-статусом, клавиши команд своей системы, сессию в pty,
// слежение за рабочим каталогом сессии по событиям хуков, размер шрифта и завершение по SIGTERM при живой сессии.
// Нужен дисплей (на Linux - xvfb-run).
// Ничего не пишет вне временного каталога, свой `claude` и ~/.claude не трогает (CLAUDE_CONFIG_DIR указывает в него).
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { appVersion } from './app-version.mjs';
import { fakeEngine, fakeGzip } from './lib/fake-engine.mjs';
import { cdp, clickMenu, launch as driverLaunch, prepareFixtures, root, sleep, sockets, stop, waitFor } from './lib/driver.mjs';

const version = appVersion(root);
const versionRe = version.replaceAll('.', '\\.');
const electronArgs = process.argv.slice(2);

const base = realpathSync(mkdtempSync(join(tmpdir(), 'cyborg-smoke-')));
const userData = join(base, 'userdata');
const repo = join(base, 'repo');
const worktree = join(base, 'repo-wt');
for (const dir of [userData, repo]) mkdirSync(dir);
// Встроенных кнопок полосы в коде нет: набор из четырёх кнопок лежит в общем слое, как у оператора.
const seedBar = [
  { label: 'Сливай', text: 'сливай', submit: true, hotkey: 'F1', description: 'Фраза «сливай»: слить PR текущей ветки.' },
  { label: 'Сделай PR', text: 'сделай PR', submit: true, hotkey: 'F2', description: 'Фраза «сделай PR»: открыть PR из текущей ветки.' },
  { label: 'Мердж', text: 'открой PR текущей ветки, если его ещё нет, и смерджи его в целевую ветку', submit: false, hotkey: 'F3', description: 'Вставляет без Enter просьбу открыть PR ветки, если его нет, и слить его в целевую ветку: проверьте и нажмите Enter сами.' },
  { label: 'Приберись', text: 'приберись', submit: true, hotkey: 'F4', description: 'Фраза «приберись»: убрать за собой, например слитые ветки.' },
];
writeFileSync(join(userData, 'commands.json'), JSON.stringify(seedBar));
// После первой записи слой проекта лежит в .cyborg/project.json репозитория, настройки машины - в userData/config.json.
const projectFile = join(repo, '.cyborg', 'project.json');
const configFile = join(userData, 'config.json');
const readJson = (file) => JSON.parse(readFileSync(file, 'utf8'));
const editJson = (file, change) => writeFileSync(file, JSON.stringify(change(readJson(file))));

const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=smoke', '-c', 'user.email=smoke@example.com', '-C', cwd, ...args], { stdio: 'pipe' });
git(repo, 'init', '-q', '-b', 'main');
writeFileSync(join(repo, 'a.txt'), 'hello\n');
git(repo, 'add', 'a.txt');
git(repo, 'commit', '-q', '-m', 'init');
writeFileSync(join(repo, 'a.txt'), 'hello\nchanged\n');
git(repo, 'worktree', 'add', '-q', '-b', 'smoke-wt', worktree);
// Ветка с ключом проекта Jira: диалог проекта предложит SMK (FR-11012).
git(repo, 'branch', 'smk-5-feature');
// Smoke - проект с включённым GitHub (кнопки панели есть), Bare - тот же репозиторий без источников (кнопок нет, FR-1001).
writeFileSync(
  join(userData, 'projects.json'),
  JSON.stringify({
    projects: [
      { id: 'p1', name: 'Smoke', description: '', repos: [repo], trackers: { github: true, gitlab: false }, jira: { enabled: true, projects: [] } },
      { id: 'p2', name: 'Bare', description: '', repos: [repo], trackers: { github: false, gitlab: false } },
    ],
    lastProjectId: 'p1',
  }),
);

// Подставные claude, gh, jira и каталог настроек Claude - из fixtures/ (их же берут замеры и проигрыватель записей).
const fixture = prepareFixtures(base);
const { argsLog: fakeArgsLog, pluginLog, claudeHome } = fixture;
// Хаб по теме GitHub ходит в сеть: в пробе он отключён заранее.
writeFileSync(join(userData, 'hubs.json'), JSON.stringify({ custom: [], disabled: ['github-topic'] }));

const mac = process.platform === 'darwin';
const commandModifier = mac ? 4 : 2; // CDP: Alt=1, Ctrl=2, Meta=4, Shift=8
const foreignModifier = mac ? 2 : 4;
const SHIFT = 8;

let app;
let stderrOfMain;
let ws;
const extraApps = [];
const log = (text) => console.log(`smoke: ${text}`);

async function cleanup() {
  for (const socket of [ws, ...sockets]) {
    try {
      socket?.close();
    } catch {}
  }
  for (const extra of extraApps) if (extra.exitCode === null) extra.kill('SIGKILL');
  if (app && app.exitCode === null) {
    // SIGTERM при живой сессии: Ctrl+C в терминале, kill и остановка в CI не должны упираться в подтверждение выхода.
    app.kill('SIGTERM');
    const exited = await Promise.race([new Promise((r) => app.once('exit', () => r(true))), sleep(5000).then(() => false)]);
    if (!exited) {
      console.error('smoke: ОШИБКА: приложение с работающей сессией не завершилось по SIGTERM за 5 с');
      process.exitCode = 1;
      app.kill('SIGKILL');
    }
  }
  // Сессия, пережившая убитый Electron, держит каналы вывода и не даёт скрипту завершиться: чистим по пути этого прогона.
  // Код pkill не смотрится: 1 - процессов не осталось, это обычный исход.
  spawnSync('pkill', ['-f', base]);
  app?.stdout.destroy();
  app?.stderr.destroy();
  rmSync(base, { recursive: true, force: true });
}

const launch = (dataDir, args = [], cwd = root, env = {}) => driverLaunch({ dataDir, args, cwd, electronArgs, env: { ...fixture.env, ...env } });

async function terminate(proc, tail) {
  const exited = await stop(proc);
  assert.ok(exited, `приложение не завершилось по SIGTERM за 8 с\n${tail?.() ?? ''}`);
}

async function main() {
  const startedAt = performance.now();
  const started = await launch(userData);
  app = started.proc;
  stderrOfMain = started.stderr;
  const page = await waitFor('страница окна', async () => (await started.pages())[0]);
  const mainEv = (await cdp(started.inspect)).ev;
  const cdpPage = await cdp(page.webSocketDebuggerUrl);
  ws = cdpPage.socket;
  const { send, ev } = cdpPage;
  const combo = async (modifiers, key, code, vk) => {
    const k = { key, code, windowsVirtualKeyCode: vk, modifiers };
    await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...k });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', ...k });
  };
  const wheelUp = (modifiers) => send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: 600, y: 400, deltaX: 0, deltaY: -100, modifiers });
  const text = (selector) => ev(`document.querySelector(${JSON.stringify(selector)})?.innerText ?? ''`);
  // На невысоком окне (раннер macOS) длинный ARGS подставного claude уносит первые строки за верх: смотрим и начало вывода.
  const terminalText = async () => {
    const shown = () => ev('(() => { const e = [...document.querySelectorAll(".xterm-rows")].find((x) => x.offsetParent); return e ? e.innerText : ""; })()');
    const visible = await shown();
    const box = await ev('(() => { const e = [...document.querySelectorAll(".xterm-screen")].find((x) => x.offsetParent); if (!e) return null; const r = e.getBoundingClientRect(); return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) }; })()');
    if (!box) return visible;
    const wheel = (deltaY) => send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: box.x, y: box.y, deltaX: 0, deltaY });
    // Одно событие колеса Chromium ограничивает несколькими строками, как бы велик ни был deltaY.
    const roll = async (deltaY) => {
      const pages = [await shown()];
      for (let step = 0; step < 40; step++) {
        await wheel(deltaY);
        await sleep(150);
        const page = await shown();
        if (page === pages.at(-1)) break;
        pages.push(page);
      }
      return pages;
    };
    const pages = await roll(-100000);
    await roll(100000);
    return [...pages.reverse(), visible].join('\n');
  };
  const tabs = () => ev('document.querySelectorAll("#session-list > *").length');
  const fontSize = () => ev('localStorage.getItem("cyborg.fontSize")');

  // Заголовок окна - «Проект - Cyborg v.мажор.минор.ДДММ-хеш»; проект появляется после загрузки списка проектов.
  const title = () => ev('document.title');
  await waitFor('окно приложения', async () => (await title()).includes(`Cyborg v.${version}`));
  log(`окно открыто (${Math.round(performance.now() - startedAt)} мс от запуска)`);

  await waitFor('проект и дерево', async () => /Smoke/.test(await text('#project-select')) && /a\.txt/.test(await text('#tree')));
  assert.match(await text('#tree'), /\bM\b/, 'изменённый файл без отметки M git-статуса');
  log(`проект, дерево и git-статус (${Math.round(performance.now() - startedAt)} мс от запуска)`);

  // Окно поиска не висит на экране: его открывает пункт меню «Поиск».
  assert.equal(await ev('document.querySelector("#search-dialog").open'), false, 'окно поиска открыто без вызова');
  assert.equal(await ev('!!document.querySelector("#tree-filter")'), false, 'постоянное поле поиска над деревом осталось');
  assert.equal(await clickMenu(mainEv, 'Найти файл…', 'Поиск'), true, '«Найти файл…» недоступен при выбранном проекте');
  await waitFor('окно поиска открыто', async () => ev('document.querySelector("#search-dialog").open'));
  const searchFor = (value) =>
    ev(`(() => { const f = document.querySelector('#search-input'); f.value = ${JSON.stringify(value)}; f.dispatchEvent(new Event('input')); })()`);
  const toggle = (id) => ev(`document.querySelector('#${id}').click()`);
  await searchFor('A.T');
  await waitFor('найден a.txt, часть имени подсвечена', async () => (await ev('document.querySelector("#search-results mark")?.textContent ?? ""')) === 'a.t');
  await searchFor('нет-такого');
  await waitFor('нет совпадений', async () => /Нет совпадений/.test(await text('#search-status')) && !(await ev('!!document.querySelector("#search-results [role=option]")')));
  await toggle('search-regex');
  await searchFor('(');
  await waitFor('негодное выражение названо, а не брошено', async () => /Выражение не разобрано/.test(await text('#search-status')) && (await ev('document.querySelector("#search-input").getAttribute("aria-invalid")')) === 'true');
  await searchFor('^a\\.t.t$');
  await waitFor('регулярное выражение находит a.txt', async () => (await ev('document.querySelector("#search-results [role=option]")?.textContent ?? ""')).startsWith('a.txt'));
  await toggle('search-regex');
  await searchFor('a.t');
  await waitFor('снова подстрока', async () => /Найдено/.test(await text('#search-status')));
  await combo(0, 'Enter', 'Enter', 13);
  await waitFor('Enter открыл файл и закрыл окно', async () => !(await ev('document.querySelector("#search-dialog").open')) && /a\.txt/.test(await text('#file-preview .file-header')));
  log('поиск файла: меню, часть имени без учёта регистра, нет совпадений, регулярное выражение и его ошибка, Enter открывает файл');

  // Поиск по содержимому: меню открывает окно сразу в нужном виде, результат - строка, Enter переходит к ней.
  const modeSelected = (index) => ev(`document.querySelectorAll('#search-modes [role=tab]')[${index}].getAttribute('aria-selected')`);
  const cursorLine = () => ev('window.monaco?.editor.getEditors().map((e) => e.getPosition()?.lineNumber).filter(Boolean).join(",") ?? ""');
  assert.equal(await clickMenu(mainEv, 'Найти в файлах…', 'Поиск'), true, '«Найти в файлах…» недоступен');
  await waitFor('окно открыто на «Текст»', async () => (await ev('document.querySelector("#search-dialog").open')) && (await modeSelected(1)) === 'true');
  await searchFor('CHAN');
  await waitFor('строка найдена, совпадение подсвечено', async () => {
    const status = await text('#search-status');
    const mark = await ev('document.querySelector("#search-results mark")?.textContent ?? ""');
    if (status.includes('Найдено 1') && mark === 'chan') return true;
    throw new Error(`подпись «${status}», подсветка «${mark}», результаты «${await text('#search-results')}»`);
  });
  assert.match(await text('#search-results'), /changed[\s\S]*a\.txt:2/, 'строка результата: текст и «файл:строка»');
  await toggle('search-word');
  await waitFor('целое слово: «chan» не слово', async () => /Нет совпадений/.test(await text('#search-status')));
  await toggle('search-word');
  await toggle('search-regex');
  await searchFor('^ch.*ed$');
  await waitFor('выражение находит строку', async () => (await text('#search-status')).includes('Найдено 1'));
  await searchFor('(');
  await waitFor('негодное выражение git названо', async () => /Выражение не разобрано/.test(await text('#search-status')) && (await ev('document.querySelector("#search-input").getAttribute("aria-invalid")')) === 'true');
  await toggle('search-regex');
  await searchFor('changed');
  await waitFor('снова подстрока', async () => (await text('#search-status')).includes('Найдено 1'));
  await combo(0, 'Enter', 'Enter', 13);
  await waitFor('Enter открыл файл на строке 2', async () => !(await ev('document.querySelector("#search-dialog").open')) && (await cursorLine()).split(',').includes('2'));
  log('поиск в файлах: меню, подсветка, целое слово, выражение и его ошибка, Enter переходит к строке');

  assert.equal(await clickMenu(mainEv, 'Найти в изменениях…', 'Поиск'), true, '«Найти в изменениях…» недоступен');
  await waitFor('окно открыто на «Изменения»', async () => (await ev('document.querySelector("#search-dialog").open')) && (await modeSelected(2)) === 'true');
  await searchFor('changed');
  await waitFor('найдена добавленная строка со знаком +', async () => (await text('#search-status')).includes('Найдено 1') && (await text('#search-results .search-sign')) === '+');
  await searchFor('hello');
  await waitFor('неизменённая строка в изменениях не ищется', async () => /Нет совпадений/.test(await text('#search-status')));
  await ev('document.querySelectorAll("#search-modes [role=tab]")[0].click()');
  await waitFor('вид «Файлы» по клику на вкладку', async () => (await modeSelected(0)) === 'true');
  await ev('document.querySelector("#search-dialog").close()');
  log('поиск в изменениях: знак строки, неизменённое не находится, вкладки видов');

  // Окно «Расширения»: меню открывает вкладку, область и фильтр меняют состав, действия идут вызовами `claude plugin`, секреты MCP на экран не попадают.
  const extOpen = () => ev('document.querySelector("#ext-dialog").open');
  const extRows = () => ev('[...document.querySelectorAll("#ext-tree [role=treeitem] .ext-label")].map((l) => l.textContent).join("|")');
  const extTab = (index) => ev(`document.querySelectorAll('#ext-tabs [role=tab]')[${index}].click()`);
  const extSet = (id, value) => ev(`(() => { const f = document.querySelector('#${id}'); f.value = ${JSON.stringify(value)}; f.dispatchEvent(new Event('input')); })()`);
  const extButton = (row, label) =>
    ev(`(() => {
      const r = [...document.querySelectorAll('#ext-tree [role=treeitem]')].find((x) => x.querySelector('.ext-label')?.textContent === ${JSON.stringify(row)});
      const b = r && [...r.querySelectorAll('button')].find((x) => x.textContent === ${JSON.stringify(label)});
      if (b) b.click();
      return !!b;
    })()`);
  const extPanel = () => ev('!document.querySelector("#ext-action").hidden');
  const extResult = () => text('#ext-action-result');
  const pluginCalls = () => (existsSync(pluginLog) ? readFileSync(pluginLog, 'utf8') : '');
  const rowsHave = (...labels) => async () => {
    const rows = await extRows();
    if (labels.every((l) => rows.split('|').includes(l))) return true;
    throw new Error(`строки: ${rows}; подпись: ${await text('#ext-status')}`);
  };
  assert.equal(await extOpen(), false, 'окно расширений открыто без вызова');
  assert.equal(await clickMenu(mainEv, 'Магазины…', 'Расширения'), true, '«Магазины…» недоступны при выбранном проекте');
  await waitFor('окно расширений на «Магазинах»', async () => (await extOpen()) && (await ev('document.querySelectorAll("#ext-tabs [role=tab]")[0].getAttribute("aria-selected")')) === 'true');
  await waitFor('магазин виден', rowsHave('smoke-market'));
  assert.equal(await ev('document.querySelector(".ext-view[data-view=project]").getAttribute("aria-pressed")'), 'true', 'без сессии область - «Проект»');
  assert.equal(await ev('document.querySelector(".ext-view[data-view=session]").disabled'), true, '«Сессия» без сессии недоступна');
  await extSet('ext-filter', 'smk-skill');
  await waitFor('фильтр раскрыл ветку до скилла', rowsHave('smoke-market', 'smk-plugin', '/smk-plugin:smk-skill'));
  await extSet('ext-filter', 'smk-remote');
  await waitFor('удалённый плагин найден', rowsHave('smoke-market', 'smk-remote'));
  assert.equal(await extButton('smk-remote', 'Установить…'), true, 'у плагина нет кнопки установки');
  await waitFor('форма установки', async () => (await extPanel()) && /smk-remote@smoke-market/.test(await text('#ext-action-title')));
  assert.equal(await ev('document.querySelector("#ext-action-scope").value'), 'local', 'установка в проекте по умолчанию локальная');
  await ev('document.querySelector("#ext-action").requestSubmit()');
  await waitFor('установка выполнена', async () => /Готово: smk-remote@smoke-market/.test(await extResult()));
  assert.match(pluginCalls(), /plugin install smk-remote@smoke-market --scope local --json/, 'claude plugin install вызван не так');
  assert.doesNotMatch(pluginCalls(), /\s(-y|--yes|--accept-command)\b/, 'установка подтвердила чужую команду');
  await ev('document.querySelector("#ext-action-cancel").click()');
  await extSet('ext-filter', '');

  await extTab(1);
  await waitFor('установленные: личный скилл и плагин пользователя', rowsHave('smk-plugin', '/own-skill'));
  assert.match(await extRows(), /Везде · для вас во всех проектах/, 'нет группы «Везде»');
  assert.equal(await extButton('smk-plugin', 'Удалить…'), true, 'у плагина нет кнопки удаления');
  await waitFor('форма удаления', async () => (await extPanel()) && /smk-plugin@smoke-market/.test(await text('#ext-action-title')));
  await ev('document.querySelector("#ext-action").requestSubmit()');
  await waitFor('удаление выполнено', async () => /Готово: smk-plugin@smoke-market/.test(await extResult()));
  assert.match(pluginCalls(), /plugin uninstall smk-plugin@smoke-market --scope user --json/, 'claude plugin uninstall вызван не так');
  await ev('document.querySelector("#ext-action-cancel").click()');

  await extTab(2);
  await waitFor('сервер MCP из настроек', rowsHave('smk-mcp'));
  assert.match(await text('#ext-tree'), /http · https:\/\/mcp\.example\.com/, 'подпись сервера: транспорт и хост');
  assert.equal(await ev('document.querySelector("#ext-dialog").outerHTML.includes("SMOKE_SECRET")'), false, 'секрет сервера MCP попал на экран');
  assert.doesNotMatch(await extRows(), /claude\.ai/, 'коннекторы показаны без проверки связи');
  await ev('document.querySelector("#ext-probe").click()');
  await waitFor('связь проверена', async () => /подключён/.test(await text('#ext-tree')) && /claude\.ai Gmail/.test(await extRows()));

  await extTab(3);
  await waitFor('встроенные хабы и их магазины', rowsHave('Anthropic', 'claude-plugins-official', 'claude-community', 'DEX', 'dex-claude-marketplace', 'GitHub', 'claude-code-workflows', 'ruflo', 'GitHub: поиск по теме'));
  assert.match(await text('#ext-tree'), /отключён/, 'хаб GitHub в пробе отключён, чтобы смоук не ходил в сеть');
  assert.equal(await extButton('Anthropic', 'Отключить'), true);
  await waitFor('хаб Anthropic отключён: магазинов в нём не видно', async () => !(await extRows()).includes('claude-community'));
  await extButton('Anthropic', 'Подключить');
  await waitFor('хаб Anthropic включён снова', rowsHave('claude-community'));
  await ev('document.querySelector("#ext-add-hub").click()');
  await waitFor('форма хаба', extPanel);
  await extSet('ext-action-name', 'Чужой');
  await extSet('ext-action-source', 'http://plain.example/hub.json');
  await ev('document.querySelector("#ext-action").requestSubmit()');
  await waitFor('http-адрес хаба отклонён', async () => /https/.test(await extResult()) && (await ev('document.querySelector("#ext-action-result").className')) === 'failed');
  await ev('document.querySelector("#ext-action-cancel").click()');
  assert.equal(await extButton('dex-claude-marketplace', 'Подключить…'), true, 'у магазина хаба нет кнопки подключения');
  await waitFor('форма подключения с адресом', async () => (await extPanel()) && (await ev('document.querySelector("#ext-action-source").value')) === 'dex-it/ai-kit');
  await ev('document.querySelector("#ext-action").requestSubmit()');
  await waitFor('магазин подключён', async () => /Магазин подключён/.test(await extResult()));
  assert.match(pluginCalls(), /plugin marketplace add dex-it\/ai-kit --scope local --json/, 'claude plugin marketplace add вызван не так');
  await ev('document.querySelector("#ext-action-cancel").click()');
  await ev('document.querySelector("#ext-close").click()');
  await waitFor('окно расширений закрыто', async () => !(await extOpen()));
  log('расширения: меню, вкладки, область, фильтр, установка и удаление плагина, MCP без секретов и проверка связи, хабы и подключение магазина');

  assert.match(await title(), new RegExp(`^Smoke - Cyborg v\\.${versionRe}$`), 'заголовок окна: проект, приложение и версия');
  log('заголовок окна с проектом и версией');

  // Прежний projects.json открывается как есть: «Недавние» получают его путь, замок лежит рядом, строка меню видна без Alt.
  const legacyFile = join(userData, 'projects.json');
  assert.deepEqual(JSON.parse(readFileSync(join(userData, 'recent-workspaces.json'), 'utf8')), { recent: [legacyFile] }, 'прежний файл не попал в «Недавние»');
  assert.match(readFileSync(`${legacyFile}.lock`, 'utf8'), /^\d+$/, 'нет замка с pid рядом с projects.json');
  assert.equal(await mainEv('process.mainModule.require("electron").BrowserWindow.getAllWindows()[0].isMenuBarAutoHide()'), false, 'строка меню скрыта');
  log('прежний projects.json: «Недавние», замок, строка меню видна');

  const shortcut = `${mac ? 'Cmd' : 'Ctrl'}+Shift+N`;
  assert.equal(await ev('window.cyborg.platform'), process.platform);
  assert.ok((await text('#empty')).includes(shortcut), 'подсказка пустого экрана без клавиши своей системы');
  assert.ok((await ev('document.querySelector("#new-session").title')).includes(shortcut), 'подсказка кнопки без клавиши своей системы');
  log(`подсказки называют ${shortcut}`);

  await combo(foreignModifier | SHIFT, 'N', 'KeyN', 78);
  await sleep(700);
  assert.equal(await tabs(), 0, 'чужой модификатор открыл сессию');
  await combo(commandModifier | SHIFT, 'N', 'KeyN', 78);
  await waitFor('вкладка сессии', async () => (await tabs()) === 1);
  await waitFor('вывод подставного claude в терминале', async () => /fake-claude ready/.test(await terminalText()));
  log('новая сессия по клавише своей системы, pty и терминал');

  // На невысоком окне (раннер macOS) строка fake-claude ready уходит за верх: выделяется любая видимая непустая.
  const readyRow = await ev(`(() => { const r = [...document.querySelectorAll('.xterm-rows > div')].find((d) => d.offsetParent && d.textContent.trim().length > 4); if (!r) return null; const b = r.getBoundingClientRect(); return { x: Math.round(b.left + 2), y: Math.round(b.top + b.height / 2), text: r.textContent }; })()`);
  assert.ok(readyRow, 'в терминале нет видимой непустой строки');
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: readyRow.x, y: readyRow.y, button: 'left', buttons: 1, clickCount: 1 });
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: readyRow.x + 160, y: readyRow.y, button: 'left', buttons: 1 });
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: readyRow.x + 160, y: readyRow.y, button: 'left', buttons: 0, clickCount: 1 });
  const shiftKey = { key: 'Shift', code: 'ShiftLeft', windowsVirtualKeyCode: 16 };
  await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...shiftKey, modifiers: SHIFT });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', ...shiftKey, modifiers: 0 });
  const side = () => ev(`(() => { const d = [...document.querySelectorAll('.side-dialog')].find((x) => !x.hidden); return d ? { fragment: d.querySelector('.side-fragment').textContent, answer: d.querySelector('.side-answer')?.textContent ?? '', focus: d.contains(document.activeElement) } : null; })()`);
  const asked = await waitFor('окно вопроса по выделенному', async () => ((await side())?.answer.includes('cyborg-ask') ? side() : null));
  assert.ok(asked.fragment.trim().length > 0 && readyRow.text.includes(asked.fragment.trim().slice(0, 4)), `фрагмент окна: ${asked.fragment}`);
  assert.equal(asked.focus, true, 'фокус не в окне вопроса');
  await combo(0, 'Escape', 'Escape', 27);
  await waitFor('Esc закрыл окно вопроса и вернул фокус терминалу', async () => (await side()) === null && (await ev('document.activeElement?.classList.contains("xterm-helper-textarea")')));
  log('выделение и отдельный Shift: окно вопроса по сессии, без мода cyborg-ask - понятный отказ, Esc возвращает в терминал');

  await ev(`window.cyborg.input(1, 'cd ${worktree}\\r')`);
  await waitFor('переход дерева в worktree по событию хука', async () => (await text('#tree-meta')).includes(worktree));
  log('рабочий каталог сессии отслежен по событиям хуков');

  // С сессией окно расширений открывается в области «Сессия»; рабочий каталог сессии (worktree) и репозиторий запуска читаются оба.
  assert.equal(await clickMenu(mainEv, 'Установленные плагины и скиллы…', 'Расширения'), true, 'пункт расширений недоступен при сессии');
  await waitFor('область «Сессия»', async () => (await ev('document.querySelector("#ext-dialog").open')) && (await ev('document.querySelector(".ext-view[data-view=session]").getAttribute("aria-pressed")')) === 'true');
  assert.equal(await ev('document.querySelector(".ext-view[data-view=session]").disabled'), false, '«Сессия» недоступна при сессии');
  assert.match(await text('#ext-note'), /^Сессия: repo-wt/, 'подпись области называет рабочий каталог сессии');
  await waitFor('в области «Сессия» виден плагин пользователя', async () => /smk-plugin/.test(await text('#ext-tree')));
  await ev('document.querySelector("#ext-close").click()');
  log('расширения при сессии: область «Сессия» по умолчанию, рабочий каталог сессии');

  // Каналы файлов и git отвечают только по репозиториям проекта и каталогам сессий (ADR-0002, п.5): worktree вне репозитория -
  // каталог сессии, соседний каталог и корень файловой системы - нет.
  const answer = (call) => ev(`${call}.then((v) => 'принят: ' + JSON.stringify(v), (e) => String(e.message))`);
  for (const call of ["listDir('/')", `listDir('${base}')`, "readFile('/etc/hosts')", "gitRoot('/tmp')", "gitStatus('/')", "gitHeadContent('/etc/hosts')"]) {
    assert.match(await answer(`window.cyborg.${call}`), /Путь вне репозиториев/, `${call} не отклонён`);
  }
  assert.match(await answer(`window.cyborg.listDir('${repo}')`), /a\.txt/, 'каталог репозитория проекта не читается');
  assert.match(await answer(`window.cyborg.listDir('${worktree}')`), /a\.txt/, 'каталог сессии вне репозиториев не читается');
  log('пути вне репозиториев и сессий отклонены, свои читаются');

  // FR-1001: кнопка «Задачи» открывает и закрывает панель; переход к сессии закрывает; без источников кнопок нет.
  const panelOpen = async () => !(await ev('document.querySelector("#tasks-panel").hidden'));
  assert.equal(await ev('document.querySelector("#tasks-toggle").hidden'), false, 'у проекта с источником нет кнопки «Задачи»');
  await ev('document.querySelector("#tasks-toggle").click()');
  await waitFor('панель задач открыта кнопкой', panelOpen);
  await ev('document.querySelector("#tasks-toggle").click()');
  await waitFor('панель задач закрыта той же кнопкой', async () => !(await panelOpen()));
  await ev('document.querySelector("#tasks-toggle").click()');
  await waitFor('панель задач открыта снова', panelOpen);
  await ev('document.querySelector("#session-list > *").click()');
  await waitFor('переход к сессии закрыл панель', async () => !(await panelOpen()));
  await ev('document.querySelector("#tasks-toggle").click()');
  await waitFor('панель задач открыта перед сменой проекта', panelOpen);
  await ev('(() => { const s = document.querySelector("#project-select"); s.value = "p2"; s.dispatchEvent(new Event("change")); })()');
  await waitFor('открытая панель закрылась у проекта без источников', async () => !(await panelOpen()));
  await waitFor('у проекта без источников нет кнопок панели', async () => (await ev('document.querySelector("#tasks-toggle").hidden && document.querySelector("#mrs-toggle").hidden')) === true);
  assert.equal(await ev('document.querySelector("#status-toggle").hidden'), true, 'у проекта без источников есть кнопка «Статус»');
  await ev('(() => { const s = document.querySelector("#project-select"); s.value = "p1"; s.dispatchEvent(new Event("change")); })()');
  await waitFor('кнопки вернулись с проектом с источником', async () => (await ev('document.querySelector("#tasks-toggle").hidden')) === false);
  log('панель задач: кнопка открывает и закрывает, сессия закрывает, без источников кнопок нет');

  // FR-11012: выбор проектов Jira в свойствах проекта - список из `jira project list`, подсказка по веткам, ручной ключ, сохранение.
  // Проекты управляются из системного меню «Воркспейс», кнопки ⋯ на панели нет.
  assert.equal(await ev('!document.querySelector("#project-menu-open") && !document.querySelector("#project-menu")'), true, 'на панели осталось меню проекта');
  assert.equal(await clickMenu(mainEv, 'Свойства проекта…'), true, '«Свойства проекта» недоступны при выбранном проекте');
  await waitFor('диалог проекта открыт', async () => (await ev('document.querySelector("#project-dialog").open')) === true);
  await waitFor('список проектов Jira в диалоге', async () => (await ev('document.querySelectorAll("#project-jira-list .jira-row").length')) === 2);
  assert.match(await text('#project-jira-list'), /SMK\s+Smoke/, 'в списке нет проекта SMK с названием');
  assert.match(await text('#project-jira-chosen'), /Не выбрано/, 'без выбора диалог не сказал про проект по умолчанию');
  await waitFor('подсказка проекта по веткам репозитория', async () => /SMK · 1/.test(await text('#project-jira-suggest')));
  await ev('document.querySelector("#project-jira-suggest button").click()');
  assert.match(await text('#project-jira-chosen'), /SMK ×/, 'подсказка не выбрала проект');
  await ev(`(() => { const f = document.querySelector("#project-jira-filter"); f.value = "oth"; f.dispatchEvent(new Event("input")); })()`);
  assert.equal(await ev('document.querySelectorAll("#project-jira-list .jira-row").length'), 1, 'поиск не сузил список');
  await ev(`(() => { const f = document.querySelector("#project-jira-filter"); f.value = "OTH"; f.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })); })()`);
  assert.match(await text('#project-jira-chosen'), /SMK ×\s*OTH ×/, 'введённый ключ не добавлен');
  assert.ok(await ev('document.querySelector("#project-dialog").open'), 'Enter в поиске отправил форму');
  // Предел проектов: Enter с лишним ключом его не добавляет, а сказанная ошибка не переживает снятие проекта и не блокирует «Сохранить».
  const typeKey = (key) => ev(`(() => { const f = document.querySelector("#project-jira-filter"); f.value = ${JSON.stringify(key)}; f.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })); })()`);
  for (let i = 1; i <= 8; i++) await typeKey(`LIM${i}`);
  await typeKey('OVER');
  assert.doesNotMatch(await text('#project-jira-chosen'), /OVER/, 'одиннадцатый проект добавлен сверх предела');
  assert.notEqual(await ev('document.querySelector("#project-jira-filter").validationMessage'), '', 'предел не назван');
  for (let i = 1; i <= 8; i++) await ev(`[...document.querySelectorAll("#project-jira-chosen .chip-button")].find((b) => b.textContent === "LIM${i} ×").click()`);
  assert.equal(await ev('document.querySelector("#project-jira-filter").validationMessage'), '', 'ошибка предела осталась после снятия проекта');
  assert.ok(await ev('document.querySelector("#project-dialog form").checkValidity()'), 'ошибка предела блокирует «Сохранить»');
  await ev('document.querySelector("#project-dialog button[value=save]").click()');
  await waitFor('диалог закрыт сохранением', async () => (await ev('document.querySelector("#project-dialog").open')) === false);
  await waitFor('выбранные проекты Jira сохранены', async () => (await ev('window.cyborg.loadProjects().then((s) => JSON.stringify(s.projects.find((p) => p.id === "p1").jira))')) === '{"enabled":true,"projects":["SMK","OTH"]}');
  log('выбор проектов Jira: список, подсказка по веткам, поиск, ручной ключ, сохранение');

  // FR-11002..FR-11008: кнопка «Статус» - карточка с задачей Jira, детали, закрытие, сессия по задаче с промптом из ключа.
  const popoverOpen = async () => !(await ev('document.querySelector("#status-popover").hidden'));
  const visibleTerminal = () => ev('(() => { const e = [...document.querySelectorAll(".xterm-rows")].find((x) => x.offsetParent); return e ? e.innerText : ""; })()');
  assert.equal(await ev('document.querySelector("#status-toggle").hidden'), false, 'у проекта с источниками нет кнопки «Статус»');
  await ev('document.querySelector("#status-toggle").click()');
  await waitFor('карточка статуса открыта кнопкой', popoverOpen);
  await waitFor('задача Jira в карточке', async () => /SMK-1/.test(await text('#status-popover')));
  assert.equal(await ev('[...document.querySelectorAll("#status-popover .status-link")].filter((e) => e.textContent === "SMK-1").length'), 1, 'задача двух выбранных проектов показана дважды');
  assert.equal(await ev('document.querySelector("#status-toggle .status-dot").dataset.level'), 'unknown', 'без входа в gh уровень не unknown');
  assert.match(await text('#status-popover'), /нет remote GitHub или GitLab/, 'карточка не объяснила, почему нет данных о MR');
  await ev('[...document.querySelectorAll(".status-link")].find((e) => e.textContent === "SMK-1").click()');
  await waitFor('детали задачи Jira', async () => /Описание из Jira/.test(await text('#status-popover')) && /Комментарий из Jira/.test(await text('#status-popover')));
  assert.ok(await popoverOpen(), 'клик внутри карточки с перерисовкой закрыл её');
  await ev('document.body.click()');
  await waitFor('клик снаружи закрыл карточку', async () => !(await popoverOpen()));
  await ev('document.querySelector("#status-toggle").click()');
  await waitFor('карточка открыта снова', popoverOpen);
  await combo(0, 'Escape', 'Escape', 27);
  await waitFor('Escape закрыл карточку', async () => !(await popoverOpen()));
  await ev('document.querySelector("#status-toggle").click()');
  await waitFor('карточка открыта перед стартом', popoverOpen);
  await ev('document.querySelector(".status-item .status-actions button").click()');
  await waitFor('карточка закрылась при старте сессии', async () => !(await popoverOpen()));
  await waitFor('вторая вкладка сессии по задаче Jira', async () => (await tabs()) === 2 && /SMK-1/.test(await text('#session-list > *:nth-child(2)')));
  // Терминал переносит длинную строку аргументов по ширине окна (в CI она уже), поэтому пробелы и переносы при сравнении не учитываются.
  await waitFor('промпт задачи Jira в аргументах claude', async () => (await visibleTerminal()).replace(/\s+/g, '').includes('ЗадачаJiraSMK-1:прочитайеё'));
  await ev('document.querySelector("#status-toggle").click()');
  await waitFor('карточка открыта после старта', popoverOpen);
  await waitFor('у задачи с сессией кнопка «К сессии»', async () => (await text('.status-item .status-actions button')) === 'К сессии');
  await ev('document.querySelector(".status-item .status-actions button").click()');
  await waitFor('повторное действие вернуло к сессии без новой вкладки', async () => !(await popoverOpen()) && (await tabs()) === 2);
  log('кнопка «Статус»: карточка с задачей Jira, детали, закрытие кликом и Escape, сессия по задаче, возврат к ней');

  // FR-12001..FR-12006: кнопки-команды под терминалом активной сессии (сейчас это сессия по задаче Jira SMK-1, ветка main).
  const squeezed = async () => (await visibleTerminal()).replace(/\s+/g, '');
  const barButtons = () => ev('[...document.querySelectorAll(".workspace-pane.active .command-button")].map((b) => b.firstChild.textContent)');
  const barButton = (label) => ev(`[...document.querySelectorAll(".workspace-pane.active .command-button")].find((b) => b.firstChild.textContent === ${JSON.stringify(label)}).click()`);
  const barNotice = () => text('.workspace-pane.active .command-notice');
  assert.deepEqual(await barButtons(), ['Сливай', 'Сделай PR', 'Мердж', 'Приберись'], 'под терминалом нет кнопок общего слоя');
  await barButton('Сливай');
  await waitFor('«Сливай» отправил текст с Enter', async () => (await squeezed()).includes('got:[сливай]'));

  const winOpen = async () => (await ev('document.querySelector("#buttons-dialog").open')) === true;
  const winRows = () => ev('[...document.querySelectorAll("#buttons-list .buttons-label")].map((n) => n.textContent)');
  const winPick = (label) => ev(`[...document.querySelectorAll("#buttons-list .buttons-row")].find((r) => r.querySelector(".buttons-label").textContent.startsWith(${JSON.stringify(label)})).click()`);
  const winField = (name, value) =>
    ev(`(() => { const f = [...document.querySelectorAll("#buttons-form .buttons-field")].find((x) => x.querySelector(".buttons-field-name").textContent === ${JSON.stringify(name)}); const i = f.querySelector("input"); if (i.type === "checkbox") i.checked = ${JSON.stringify(value)}; else i.value = ${JSON.stringify(value)}; i.dispatchEvent(new Event("change")); })()`);
  const winAction = (text) => ev(`[...document.querySelectorAll("#buttons-form button")].find((b) => b.textContent === ${JSON.stringify(text)}).click()`);
  const winAdd = async (group, label, text, submit) => {
    await ev(`document.querySelectorAll("#buttons-list .buttons-add")[${group}].click()`);
    await winField('Подпись', label);
    await winField(group === 0 ? 'Текст' : 'Промпт', text);
    if (group === 0 && submit) await winField('Отправлять с Enter', true);
    await ev('document.querySelector("#buttons-compose-create").click()');
  };
  const winMoveUp = (label) => ev(`[...document.querySelectorAll("#buttons-list .buttons-row")].find((r) => r.querySelector(".buttons-label").textContent === ${JSON.stringify(label)}).querySelector(".buttons-move").click()`);
  await clickMenu(mainEv, 'Кнопки…');
  await waitFor('окно «Кнопки» открыто', winOpen);
  await waitFor('в окне кнопки общего слоя на полосе', async () => (await winRows()).slice(0, 4).join() === 'Сливай,Сделай PR,Мердж,Приберись');
  assert.equal(await ev('document.querySelector("#buttons-layer-workspace").getAttribute("aria-pressed")'), 'true', 'окно открылось не на слое воркспейса');
  await winPick('Сливай');
  assert.match(await text('#buttons-form'), /из: общая/, 'форма не показала, откуда значение поля');
  await winAdd(0, 'A', 'a', false);
  await winPick('A');
  await winField('Сочетание', 'Ctrl+C');
  await ev('document.querySelector("#buttons-save").click()');
  await waitFor('негодное сочетание названо в окне', async () => /терминалом/.test(await text('#buttons-error')));
  assert.ok(await winOpen(), 'окно закрылось при ошибке');
  await winAction('Удалить');
  for (let i = 0; i < 3; i++) await winMoveUp('Приберись');
  for (const [label, text2, submit] of [['Ветка', 'ветка {branch}', true], ['Задача', 'задача {task}', true], ['PR', 'смерджи PR {pr}', true], ['Предложи', 'suggest', true], ['Спроси', 'ask', true], ['Вставка', 'без ввода', false]]) {
    await winAdd(0, label, text2, submit);
  }
  await winPick('Ветка');
  await winField('Сочетание', 'Alt+B');
  await ev('document.querySelector("#buttons-save").click()');
  await waitFor('окно закрыто сохранением', async () => !(await winOpen()));
  await waitFor('кнопки из воркспейса на полосе без перезапуска, общие переставлены', async () => (await barButtons()).join() === 'Приберись,Сливай,Сделай PR,Мердж,Ветка,Задача,PR,Предложи,Спроси,Вставка');
  const stored = readJson(projectFile);
  assert.equal(stored.commands.length, 8, 'кнопки не легли в файл проекта');
  assert.deepEqual(stored.commands.slice(0, 2), [{ label: 'Приберись' }, { label: 'Сливай' }], 'перестановка общих не записана местами');
  assert.equal(readJson(legacyFile).projects.length, 2, 'запись кнопок затёрла проекты');
  assert.equal(readJson(legacyFile).commands, undefined, 'слой проекта лёг в файл воркспейса');

  await barButton('Ветка');
  await waitFor('{branch} подставлена веткой сессии', async () => (await squeezed()).includes('got:[веткаmain]'));
  await barButton('Задача');
  await waitFor('{task} подставлена ключом задачи Jira', async () => (await squeezed()).includes('got:[задачаSMK-1]'));
  await barButton('PR');
  await waitFor('{pr} без PR назвал причину', async () => /PR\/MR/.test(await barNotice()));
  assert.ok(!(await squeezed()).includes('смерджи'), 'текст с неразрешённым {pr} ушёл в сессию');
  const before = ((await squeezed()).match(/got:\[веткаmain\]/g) ?? []).length;
  await combo(1, 'b', 'KeyB', 66);
  await waitFor('сочетание Alt+B нажало «Ветка»', async () => ((await squeezed()).match(/got:\[веткаmain\]/g) ?? []).length === before + 1);
  // FR-12007, FR-12008: кнопка, предложенная моделью (хвост ответа в событии Stop), - другого цвета, вставляет текст без Enter и исчезает после запроса человека.
  assert.ok(!(await barButtons()).some((label) => label.startsWith('✦')), 'до ответа модели есть предложенные кнопки');
  await barButton('Предложи');
  await waitFor('подставной claude получил «suggest»', async () => (await squeezed()).includes('suggested'));
  await waitFor('предложенные моделью кнопки на полосе', async () => (await barButtons()).includes('✦ Вставь'));
  assert.deepEqual((await barButtons()).filter((label) => label.startsWith('✦')), ['✦ Отправь', '✦ Вставь'], 'предложенных кнопок не две: предел не сработал либо реплика с «!» не отброшена');
  const paint = (label) => ev(`getComputedStyle([...document.querySelectorAll(".workspace-pane.active .command-button")].find((b) => b.firstChild.textContent === ${JSON.stringify(label)})).backgroundColor`);
  assert.notEqual(await paint('✦ Вставь'), await paint('Сливай'), 'предложенная кнопка того же цвета, что заданная');
  assert.equal(await paint('Предложи'), await paint('Сливай'), 'заданные заранее кнопки разных цветов');
  const dashed = (label) => ev(`getComputedStyle([...document.querySelectorAll(".workspace-pane.active .command-button")].find((b) => b.firstChild.textContent === ${JSON.stringify(label)})).borderStyle`);
  assert.equal(await dashed('✦ Вставь'), 'dashed', 'кнопка без submit не с пунктирной рамкой');
  assert.equal(await dashed('✦ Отправь'), 'solid', 'кнопка с submit с пунктирной рамкой');
  await barButton('✦ Отправь');
  await waitFor('предложенная кнопка с submit отправила текст с Enter', async () => (await squeezed()).includes('got:[отправьэто]'));
  await barButton('✦ Вставь');
  await waitFor('предложенная кнопка без submit вставила текст', async () => (await squeezed()).includes('вставьэто'));
  await sleep(300);
  assert.ok(!(await squeezed()).includes('got:[вставьэто]'), 'предложенная кнопка без submit нажала Enter');
  await barButton('Спроси');
  await waitFor('запрос человека убрал предложенную кнопку', async () => !(await barButtons()).some((label) => label.startsWith('✦')));

  await barButton('Вставка');
  await waitFor('«Вставка» вставила текст', async () => (await squeezed()).includes('безввода'));
  await sleep(300);
  assert.ok(!(await squeezed()).includes('got:[безввода]'), 'кнопка без submit нажала Enter');

  // Файл правят снаружи (другим редактором): полоса подхватывает его при возврате фокуса окну.
  editJson(projectFile, (file) => ({ ...file, commands: [...file.commands, { label: 'Внешняя', text: 'снаружи', submit: true }] }));
  await ev('window.dispatchEvent(new Event("focus"))');
  await waitFor('правка файла снаружи подхвачена', async () => (await barButtons()).includes('Внешняя'));

  // Общий слой: правится в том же окне, лежит в userData и ложится под кнопки воркспейса.
  await clickMenu(mainEv, 'Кнопки…');
  await waitFor('окно открыто для общего слоя', winOpen);
  await ev('document.querySelector("#buttons-layer-global").click()');
  await waitFor('окно показало общий слой', async () => (await ev('document.querySelector("#buttons-layer-global").getAttribute("aria-pressed")')) === 'true');
  await winAdd(0, 'Общая', 'для всех', true);
  await ev('document.querySelector("#buttons-save").click()');
  await waitFor('окно закрыто сохранением общего слоя', async () => !(await winOpen()));
  await waitFor('новая общая кнопка после прежних общих и перед кнопками воркспейса', async () => (await barButtons()).join().startsWith('Приберись,Сливай,Сделай PR,Мердж,Общая,Ветка'));
  assert.deepEqual(readJson(configFile).commands.slice(-1), [{ label: 'Общая', text: 'для всех', submit: true }], 'общий слой не лёг в config.json');
  assert.equal(readJson(join(userData, 'commands.json')).length, seedBar.length, 'прежний commands.json тронут записью');
  assert.ok(!readJson(projectFile).commands.some((b) => b.label === 'Общая'), 'общая кнопка попала в файл проекта');
  log('кнопки-команды: общий набор, правка в окне «Кнопки», подстановки, сочетание, вставка без Enter, правка файла снаружи, предложенные моделью, общий слой');

  // Правила по полям через окно и меню полосы: выключение, замена, захват сочетания, ✦ в кнопку, кнопка от сессии.
  const barTitle = (label) => ev(`[...document.querySelectorAll(".workspace-pane.active .command-button")].find((b) => b.firstChild.textContent === ${JSON.stringify(label)})?.title ?? ""`);
  const barMenu = (label) => ev(`[...document.querySelectorAll(".workspace-pane.active .command-button")].find((b) => b.firstChild.textContent === ${JSON.stringify(label)}).dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }))`);
  const menuItems = () => ev('[...document.querySelectorAll("#repo-menu .menu-item")].map((i) => i.textContent)');
  const menuClick = (label) => ev(`[...document.querySelectorAll("#repo-menu .menu-item")].find((i) => i.textContent.startsWith(${JSON.stringify(label)})).click()`);
  const wsCommands = () => readJson(projectFile).commands;
  const winOpenOn = async () => {
    await clickMenu(mainEv, 'Кнопки…');
    await waitFor('окно «Кнопки» открыто', winOpen);
    await ev('document.querySelector("#buttons-layer-workspace").click()');
    await waitFor('окно на слое воркспейса', async () => (await ev('document.querySelector("#buttons-layer-workspace").getAttribute("aria-pressed")')) === 'true');
  };
  const winSave = async () => {
    await ev('document.querySelector("#buttons-save").click()');
    await waitFor('окно закрыто сохранением', async () => !(await winOpen()));
  };
  await barMenu('Мердж');
  await waitFor('меню кнопки полосы', async () => (await menuItems()).length >= 2);
  assert.deepEqual(await menuItems(), ['Изменить «Мердж»…', 'Выключить в этом проекте']);
  const menuBox = await ev('(() => { const r = document.querySelector("#repo-menu").getBoundingClientRect(); return { top: r.top, bottom: r.bottom, h: innerHeight }; })()');
  assert.ok(menuBox.top >= 0 && menuBox.bottom <= menuBox.h, `меню кнопки полосы вышло за окно: ${JSON.stringify(menuBox)}`);
  await menuClick('Выключить');
  await waitFor('выключенная в воркспейсе кнопка пропала с полосы', async () => !(await barButtons()).includes('Мердж'));
  assert.ok(wsCommands().some((b) => b.label === 'Мердж' && b.disabled === true), 'выключение не записано в поле commands');
  await winOpenOn();
  await winPick('Мердж');
  await winAction('Включить');
  await winSave();
  await waitFor('включение в окне вернуло кнопку', async () => (await barButtons()).includes('Мердж'));
  assert.ok(!wsCommands().some((b) => b.label === 'Мердж' && b.disabled), 'включение не сняло отключение');
  await barMenu('Мердж');
  await waitFor('меню кнопки полосы', async () => (await menuItems()).length >= 2);
  await menuClick('Изменить');
  await waitFor('«Изменить…» открыл окно', winOpen);
  assert.equal(await ev('[...document.querySelectorAll("#buttons-form .buttons-field")].find((x) => x.querySelector(".buttons-field-name").textContent === "Подпись").querySelector("input").value'), 'Мердж', 'окно открылось не на кнопке «Мердж»');
  await ev('document.querySelector("#buttons-cancel").click()');
  await waitFor('окно закрыто', async () => !(await winOpen()));

  // Замена общей «Сливай»: новая кнопка берёт её сочетание; включение исходной сочетание не возвращает.
  assert.match(await barTitle('Сливай'), /F1/, 'у общей «Сливай» нет сочетания F1');
  await winOpenOn();
  await winPick('Сливай');
  await winAction('Заменить другой кнопкой…');
  await winField('Подпись', 'Слить');
  await winField('Текст', 'слей это');
  await ev('document.querySelector("#buttons-compose-create").click()');
  await winSave();
  await waitFor('замена встала на место', async () => { const l = await barButtons(); return l.includes('Слить') && !l.includes('Сливай'); });
  assert.match(await barTitle('Слить'), /F1/, 'новая кнопка не получила сочетание заменённой');
  await winOpenOn();
  await winPick('Сливай');
  await winAction('Включить');
  await winSave();
  await waitFor('исходная включена', async () => (await barButtons()).includes('Сливай'));
  assert.match(await barTitle('Слить'), /F1/, 'включение исходной отняло сочетание у новой');
  assert.doesNotMatch(await barTitle('Сливай'), /F1/, 'сочетание осталось и у исходной');

  // Сочетание кнопки воркспейса забирается у общей «Приберись» (F4) без ошибки, окно показывает, кому оно отдано, и даёт вернуть.
  await winOpenOn();
  await winPick('Ветка');
  await winField('Сочетание', 'F4');
  await winSave();
  await waitFor('F4 у кнопки воркспейса', async () => /F4/.test(await barTitle('Ветка')));
  assert.doesNotMatch(await barTitle('Приберись'), /F4/, 'сочетание F4 осталось и у общей');
  await winOpenOn();
  assert.match(await text('#buttons-list'), /сочетание отдано «Ветка»/, 'окно не показало, кому отдано сочетание');
  await winPick('Приберись');
  await ev('[...document.querySelectorAll("#buttons-form button")].find((b) => b.textContent.startsWith("Вернуть сочетание")).click()');
  await winSave();
  await waitFor('F4 вернулось общей', async () => /F4/.test(await barTitle('Приберись')));
  assert.doesNotMatch(await barTitle('Ветка'), /F4/, 'после возврата сочетание осталось у забравшей');

  // ✦: «Сохранить как кнопку…» открывает форму новой кнопки с полями предложения, файл не меняется до «Сохранить».
  await barButton('Предложи');
  await waitFor('предложенные кнопки', async () => (await barButtons()).includes('✦ Вставь'));
  const before2 = JSON.stringify(wsCommands());
  await barMenu('✦ Вставь');
  await waitFor('меню предложенной', async () => (await menuItems()).includes('Сохранить как кнопку…'));
  await menuClick('Сохранить как кнопку…');
  await waitFor('окно с формой предложенной', async () => (await winOpen()) && /Новая кнопка/.test(await text('#buttons-form')));
  assert.equal(await ev('[...document.querySelectorAll("#buttons-form .buttons-field")].find((x) => x.querySelector(".buttons-field-name").textContent === "Подпись").querySelector("input").value'), 'Вставь');
  assert.equal(JSON.stringify(wsCommands()), before2, 'форма предложенной кнопки записала файл до «Сохранить»');
  await ev('document.querySelector("#buttons-compose-create").click()');
  await winSave();
  await waitFor('сохранённая кнопка на полосе', async () => (await barButtons()).includes('Вставь'));
  const savedSuggest = wsCommands().find((b) => b.label === 'Вставь');
  assert.ok(savedSuggest && savedSuggest.text === 'вставь это' && savedSuggest.hotkey === undefined, 'предложенная кнопка записана неверно');
  await barButton('Спроси');
  await waitFor('предложенные убраны', async () => !(await barButtons()).some((label) => label.startsWith('✦')));

  // Кнопки правит только сессия Cyborg: рабочей, даже знающей имя инструмента, - отказ.
  const mcpFiles = readFileSync(fakeArgsLog, 'utf8').split('\n').map((l) => /--mcp-config (\S+)/.exec(l)?.[1]).filter((f) => f && existsSync(f));
  const { mcpServers: { cyborg: workMcp } } = JSON.parse(readFileSync(mcpFiles.at(-1), 'utf8'));
  const mcp = async (method, params) => (await (await fetch(workMcp.url, { method: 'POST', headers: { ...workMcp.headers, 'content-type': 'application/json', accept: 'application/json, text/event-stream' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) })).json());
  const workTools = (await mcp('tools/list', {})).result.tools.map((t) => t.name);
  assert.ok(workTools.includes('send_to_session') && !workTools.some((n) => /button/.test(n)), 'набор рабочей сессии: ' + workTools.join());
  const denied = await mcp('tools/call', { name: 'add_button', arguments: { label: 'Из сессии', text: 'привет' } });
  assert.ok(denied.error || denied.result.isError, 'рабочая сессия добавила кнопку');
  assert.ok(!wsCommands().some((b) => b.label === 'Из сессии'), 'отказ инструмента изменил файл');

  // Файл слоя правят снаружи при открытом окне: нижний слой подхватывается без переоткрытия, негодная запись остаётся открытой в форме при правке подписи.
  const wsBefore = readFileSync(projectFile, 'utf8');
  const globalBefore = readFileSync(configFile, 'utf8');
  await winOpenOn();
  editJson(configFile, (file) => ({ ...file, commands: [...file.commands, { label: 'Снаружи', text: 'снаружи', submit: true }] }));
  await ev('window.dispatchEvent(new Event("focus"))');
  await waitFor('общая кнопка снаружи появилась в окне на слое воркспейса', async () => (await winRows()).includes('Снаружи'));
  const wsJson = JSON.parse(wsBefore);
  writeFileSync(projectFile, JSON.stringify({ ...wsJson, commands: [...wsJson.commands, { label: 'X', text: '' }] }));
  await ev('window.dispatchEvent(new Event("focus"))');
  await waitFor('негодная запись видна в окне', async () => (await winRows()).includes('X'));
  await winPick('X');
  await winField('Подпись', 'Y');
  assert.match(await text('#buttons-form'), /Удалить запись/, 'форма негодной записи закрылась при правке подписи');
  await ev('window.confirm = () => true; document.querySelector("#buttons-cancel").click()');
  await waitFor('окно закрыто', async () => !(await winOpen()));
  writeFileSync(projectFile, wsBefore);
  writeFileSync(configFile, globalBefore);
  await ev('window.dispatchEvent(new Event("focus"))');
  log('кнопки: выключение из меню полосы и окна, замена с сочетанием, захват и возврат сочетания, ✦ в кнопку, отказ инструментов рабочей сессии, внешняя правка при открытом окне');

  // FR-12009: промпты кнопок запуска сессий - в окне «Кнопки», правка доходит до первого сообщения следующей сессии.
  const startedWith = async (key) => {
    const id = await ev(`window.cyborg.createSession("p1", ${JSON.stringify(repo)}, [], { jira: { key: ${JSON.stringify(key)} } })`);
    await waitFor(`подставной claude получил аргументы сессии ${key}`, async () => existsSync(fakeArgsLog) && readFileSync(fakeArgsLog, 'utf8').includes(key));
    await ev(`window.cyborg.kill(${id}); 1`);
    return readFileSync(fakeArgsLog, 'utf8').split('\n').filter((line) => line.includes(key)).at(-1);
  };
  assert.match(await startedWith('SMK-2'), /Задача Jira SMK-2: прочитай её \(jira issue view SMK-2 --comments 5\)/, 'встроенный промпт Jira изменился без правки файла');
  const beforePrompts = JSON.parse(readFileSync(legacyFile, 'utf8'));
  await clickMenu(mainEv, 'Кнопки…');
  await waitFor('окно открыто', winOpen);
  await ev('document.querySelector("#buttons-layer-global").click()');
  await waitFor('окно показало общий слой', async () => (await ev('document.querySelector("#buttons-layer-global").getAttribute("aria-pressed")')) === 'true');
  assert.ok((await winRows()).some((label) => label.startsWith('Ревью')), 'в окне нет строк кнопок запуска');
  await winPick('Сессия по задаче Jira');
  await winField('Промпт', 'Работай над {jira_kye}');
  await ev('document.querySelector("#buttons-save").click()');
  await waitFor('негодный промпт назван в окне', async () => /«jira\.start»: неизвестная подстановка \{jira_kye\}/.test(await text('#buttons-error')));
  assert.ok(await winOpen(), 'окно закрылось при ошибке');
  await winField('Промпт', 'Смоук-промпт {jira_key}');
  await winField('Описание', 'для проверки');
  // Группа «Дерево» (фича 22) стоит второй, за полосой: Jira - пятая группа, а не четвёртая.
  await winAdd(4, 'Объясни', 'Объясни {jira_key}', false);
  await ev('document.querySelector("#buttons-save").click()');
  await waitFor('окно закрыто сохранением промптов', async () => !(await winOpen()));
  const afterSave = readJson(configFile).prompts;
  assert.equal(afterSave['jira.start'].text, 'Смоук-промпт {jira_key}', 'промпт не лёг в общий файл промптов');
  assert.deepEqual(afterSave.buttons, [{ place: 'jira', label: 'Объясни', text: 'Объясни {jira_key}' }], 'своя кнопка запуска не легла в prompts.json');
  assert.deepEqual(JSON.parse(readFileSync(legacyFile, 'utf8')), beforePrompts, 'запись промптов тронула файл воркспейса');
  assert.match(await startedWith('SMK-3'), /Смоук-промпт SMK-3/, 'правка промпта не дошла до первого сообщения сессии');
  const idOwn = await ev(`window.cyborg.createSession("p1", ${JSON.stringify(repo)}, [], { jira: { key: "SMK-5" }, button: "Объясни" })`);
  await waitFor('сессия по своей кнопке получила её промпт', async () => readFileSync(fakeArgsLog, 'utf8').includes('Объясни SMK-5'));
  await ev(`window.cyborg.kill(${idOwn}); 1`);
  // Негодная запись, правленная руками, не заменяется встроенной молча: сессия не стартует и называет причину.
  editJson(configFile, (file) => ({ ...file, prompts: { 'jira.start': { text: '-p {jira_key}' } } }));
  const refused = await ev(`window.cyborg.createSession("p1", ${JSON.stringify(repo)}, [], { jira: { key: "SMK-4" } }).then(() => "стартовала", (error) => String(error))`);
  assert.match(refused, /text не может начинаться с «-»/, 'негодный промпт из файла не назван');
  assert.ok(!readFileSync(fakeArgsLog, 'utf8').includes('SMK-4'), 'сессия с негодным промптом стартовала');
  editJson(configFile, (file) => ({ ...file, prompts: afterSave }));
  log('промпты кнопок: окно «Кнопки», проверка, правка доходит до сессии, негодный промпт не стартует молча');

  // Фича 22: меню строки дерева (Shift+F10 и канал), фоновая консольная команда с согласием, итог в уведомлении, группа «Дерево» в окне «Кнопки», число фоновых команд в вопросе выхода.
  editJson(configFile, (file) => ({
    ...file,
    actions: {
      version: 1,
      entries: [
        { place: 'tree', label: 'Смоук-фон', kind: 'console', mode: 'background', text: 'echo smoke-{name}', applies: 'file' },
        { place: 'tree', label: 'Смоук-сон', kind: 'console', mode: 'background', text: 'sleep 30; echo {name}', applies: 'any' },
      ],
    },
  }));
  await ev('window.dispatchEvent(new Event("focus")); 1');
  // Системное меню и окно согласия в xvfb не кликнуть: popup и showMessageBox подменены, их содержимое записывается.
  await mainEv(`(() => {
    const { Menu, dialog } = process.mainModule.require('electron');
    globalThis.__smoke = { menus: [], consents: [], pick: 'Смоук-фон', popup: Menu.prototype.popup, box: dialog.showMessageBox, boxSync: dialog.showMessageBoxSync };
    Menu.prototype.popup = function (opts) {
      globalThis.__smoke.menus.push(this.items.map((i) => ({ label: i.label, enabled: i.enabled })));
      const pick = this.items.find((i) => i.label.startsWith(globalThis.__smoke.pick));
      setTimeout(() => { if (pick) pick.click(); opts?.callback?.(); }, 10);
    };
    dialog.showMessageBox = async (w, o) => { const opts = o ?? w; globalThis.__smoke.consents.push({ message: opts.message, detail: opts.detail, buttons: opts.buttons, cancelId: opts.cancelId }); return { response: 1, checkboxChecked: false }; };
    return 1;
  })()`);
  const rowSelector = '#tree [role="treeitem"][data-key$="\\1 a.txt"]';
  const treeKeys = () => ev('[...document.querySelectorAll("#tree [role=treeitem]")].map((r) => r.dataset.key)');
  await waitFor('строка a.txt в дереве', async () => ev(`!!document.querySelector(${JSON.stringify(rowSelector)})`)).catch(async (error) => {
    throw new Error(`${error.message}; строки: ${JSON.stringify(await treeKeys())}`);
  });
  await ev(`document.querySelector(${JSON.stringify(rowSelector)}).focus(); 1`);
  await combo(SHIFT, 'F10', 'F10', 121);
  await waitFor('меню строки открыто по Shift+F10', async () => (await mainEv('globalThis.__smoke.menus.length')) > 0);
  const menuLabels = await mainEv('globalThis.__smoke.menus[0].map((i) => i.label)');
  assert.ok(menuLabels.some((l) => l.startsWith('Смоук-фон')), `в меню строки нет действия: ${menuLabels.join(' | ')}`);
  await waitFor('окно согласия на неодобренную команду', async () => (await mainEv('globalThis.__smoke.consents.length')) > 0);
  const consent = await mainEv('globalThis.__smoke.consents[0]');
  assert.equal(consent.message, 'Выполнить команду?');
  assert.deepEqual(consent.buttons, ['Отмена', 'Выполнить']);
  assert.match(consent.detail, /Будет выполнено: echo smoke-/);
  const jobsText = () => text('#action-jobs');
  await waitFor('уведомление фоновой команды с итогом', async () => /Смоук-фон: код выхода 0/.test(await jobsText()) && /smoke-a\.txt/.test(await jobsText()));
  assert.ok(existsSync(join(userData, 'action-approvals.json')), 'одобрение не записано в action-approvals.json');
  // Канал без клавиатуры: actions:menu отдаёт выбранную подпись, повтор одобренной команды идёт без окна согласия.
  const row = { root: repo, rel: 'a.txt', kind: 'file' };
  assert.equal(await ev(`window.cyborg.actionMenu({ row: ${JSON.stringify(row)}, projectId: 'p1' })`), 'Смоук-фон');
  for (const id of await ev('window.cyborg.actionJobs().then((l) => l.filter((j) => j.state === "done").map((j) => j.id))')) await ev(`window.cyborg.closeAction(${id})`);
  const rerun = await ev(`window.cyborg.runAction({ place: 'tree', label: 'Смоук-фон', row: ${JSON.stringify(row)}, projectId: 'p1' })`);
  assert.equal(rerun.started, 'job', `повтор одобренной команды не запущен: ${JSON.stringify(rerun)}`);
  assert.equal(await mainEv('globalThis.__smoke.consents.length'), 1, 'одобренная команда снова спросила согласие');
  await waitFor('повтор завершился', async () => (await ev('window.cyborg.actionJobs().then((l) => l.filter((j) => j.state === "running").length)')) === 0);
  // ST-22005 AC-8: две идущие фоновые команды названы числом в вопросе выхода; «Отмена» оставляет Cyborg работать.
  const sleepRun = (r) => ev(`window.cyborg.runAction({ place: 'tree', label: 'Смоук-сон', row: ${JSON.stringify(r)}, projectId: 'p1' })`);
  assert.equal((await sleepRun(row)).started, 'job');
  assert.equal((await sleepRun({ root: repo, rel: '.', kind: 'root' })).started, 'job');
  await waitFor('две фоновые команды идут', async () => (await ev('window.cyborg.actionJobs().then((l) => l.filter((j) => j.state === "running").length)')) === 2);
  const quitAsked = await mainEv(`(() => {
    const { Menu, dialog } = process.mainModule.require('electron');
    let asked = null;
    dialog.showMessageBoxSync = (w, o) => { asked = (o ?? w).message; return 1; };
    const quit = Menu.getApplicationMenu().items.flatMap((i) => i.submenu?.items ?? []).find((i) => i.label === 'Выход' || i.label === 'Завершить Cyborg');
    quit.click();
    dialog.showMessageBoxSync = globalThis.__smoke.boxSync;
    return asked;
  })()`);
  assert.match(quitAsked ?? '', /Фоновых команд: 2/, `вопрос выхода не назвал число фоновых команд: ${quitAsked}`);
  for (const id of await ev('window.cyborg.actionJobs().then((l) => l.filter((j) => j.state === "running").map((j) => j.id))')) await ev(`window.cyborg.stopAction(${id})`);
  await waitFor('фоновые команды остановлены', async () => (await ev('window.cyborg.actionJobs().then((l) => l.filter((j) => j.state === "running").length)')) === 0);
  await waitFor('уведомление «остановлено»', async () => /Смоук-сон: остановлено/.test(await jobsText()));
  for (const id of await ev('window.cyborg.actionJobs().then((l) => l.map((j) => j.id))')) await ev(`window.cyborg.closeAction(${id})`);
  // Окно «Кнопки»: группа «Дерево» со встроенными пунктами и записями слоя.
  await clickMenu(mainEv, 'Кнопки…');
  await waitFor('окно «Кнопки» открыто', winOpen);
  await ev('document.querySelector("#buttons-layer-global").click()');
  await waitFor('группа «Дерево» в окне «Кнопки»', async () => /Дерево/.test(await text('#buttons-list')) && (await winRows()).some((l) => l.startsWith('Смоук-фон')));
  await ev('document.querySelector("#buttons-cancel").click()');
  await waitFor('окно «Кнопки» закрыто', async () => !(await winOpen()));
  await mainEv(`(() => { const { Menu, dialog } = process.mainModule.require('electron'); Menu.prototype.popup = globalThis.__smoke.popup; dialog.showMessageBox = globalThis.__smoke.box; return 1; })()`);
  log('действия дерева: меню строки по Shift+F10 и каналу, согласие и одобрение, фоновая команда с итогом, число фоновых команд в вопросе выхода, группа «Дерево» в окне «Кнопки»');

  // Глобальный CLAUDE.md правится из меню: текст файла в Monaco, сохранение пишет его в каталог настроек Claude, чужая правка не затирается.
  const claudeMdFile = join(claudeHome, 'CLAUDE.md');
  writeFileSync(claudeMdFile, '# Смоук\n');
  const claudeMdEditor = (call) => ev(`(() => { const e = window.monaco.editor.getEditors().find((e) => e.getContainerDomNode().closest("#claude-md-dialog")); return e.${call}; })()`);
  await clickMenu(mainEv, 'Глобальный CLAUDE.md…');
  // Фокус редактор получает после того, как диалог принял его: раньше «Сохранить» ещё ничего не делает.
  const claudeMdReady = (what) => waitFor(what, async () => await ev('Boolean(document.activeElement?.closest("#claude-md-editor"))'));
  await claudeMdReady('редактор Monaco в диалоге CLAUDE.md');
  assert.equal(await claudeMdEditor('getValue()'), '# Смоук\n', 'редактор не показал текст CLAUDE.md');
  assert.equal(await claudeMdEditor('getModel().getLanguageId()'), 'markdown', 'CLAUDE.md подсвечен не как Markdown');
  writeFileSync(claudeMdFile, '# Правка сессии\n');
  await claudeMdEditor('setValue("# Моя правка\\n")');
  await ev('document.querySelector("#claude-md-save").click()');
  await waitFor('чужая правка CLAUDE.md названа', async () => /изменился на диске/.test(await text('#claude-md-error')));
  assert.equal(readFileSync(claudeMdFile, 'utf8'), '# Правка сессии\n', 'сохранение затёрло чужую правку CLAUDE.md');
  await claudeMdEditor('setValue("# Смоук\\n")');
  await ev('document.querySelector("#claude-md-cancel").click()');
  await waitFor('диалог CLAUDE.md закрыт', async () => (await ev('document.querySelector("#claude-md-dialog").open')) === false);
  await clickMenu(mainEv, 'Глобальный CLAUDE.md…');
  await claudeMdReady('редактор CLAUDE.md открыт заново');
  await claudeMdEditor('setValue("# Моя правка\\n")');
  await ev('document.querySelector("#claude-md-save").click()');
  await waitFor('диалог CLAUDE.md закрыт сохранением', async () => (await ev('document.querySelector("#claude-md-dialog").open')) === false);
  assert.equal(readFileSync(claudeMdFile, 'utf8'), '# Моя правка\n', 'CLAUDE.md не записан');
  log('глобальный CLAUDE.md: текст в Monaco, чужая правка не затирается, сохранение пишет файл');

  // FR-3005: бросок файла ОС вне зон ничего не делает - событие отменено, курсор «нельзя».
  const stray = await ev(`(() => {
    const result = {};
    for (const type of ['dragover', 'drop']) {
      const dataTransfer = new DataTransfer();
      dataTransfer.items.add(new File(['x'], 'x.txt'));
      const event = new DragEvent(type, { dataTransfer, bubbles: true, cancelable: true });
      document.querySelector('#side-tabs').dispatchEvent(event);
      result[type] = { prevented: event.defaultPrevented, effect: dataTransfer.dropEffect };
    }
    return result;
  })()`);
  assert.deepEqual(stray, { dragover: { prevented: true, effect: 'none' }, drop: { prevented: true, effect: 'none' } }, 'бросок файла вне зон не отменён');
  log('бросок файла вне зон отменён, курсор «нельзя»');

  assert.equal(await fontSize(), null, 'размер шрифта задан до проверки');
  for (let i = 0; i < 3; i++) await wheelUp(foreignModifier);
  await sleep(300);
  assert.equal(await fontSize(), null, 'чужой модификатор с колесом изменил шрифт');
  for (let i = 0; i < 3; i++) await wheelUp(commandModifier);
  await waitFor('размер шрифта 16 после колеса', async () => (await fontSize()) === '16');
  await combo(commandModifier, '0', 'Digit0', 48);
  await waitFor('сброс размера шрифта на 13', async () => (await fontSize()) === '13');
  log('размер шрифта: колесо и сброс клавишей своей системы');

  // FR-10015: JetBrains Mono вложен в приложение; шрифт дерева и консоли выбирается в окне и возвращается к умолчанию.
  const familyOf = (selector) => ev(`getComputedStyle(document.querySelector(${JSON.stringify(selector)})).fontFamily`);
  const pickFont = (area, family) =>
    ev(`(() => { const s = document.querySelector("#fonts-${area}"); s.value = ${JSON.stringify(family)}; s.dispatchEvent(new Event("change")); return s.value; })()`);
  const faces = await ev(`Promise.all(["", "bold ", "italic ", "italic bold "].map((s) => document.fonts.load(s + '13px "JetBrains Mono"')))
    .then((found) => found.flat().map((f) => [f.weight, f.style, f.status].join(" ")))`);
  assert.deepEqual(faces, ['400 normal loaded', '700 normal loaded', '400 italic loaded', '700 italic loaded'], 'вложенный JetBrains Mono не загружен');
  const treeFont = await familyOf('#tree');
  await openSettings(mainEv, ev, 'general');
  await waitFor('список шрифтов системы', async () => (await ev('document.querySelectorAll("#fonts-tree optgroup").length')) === 2);
  const consoleFont = await ev('[...document.querySelectorAll("#fonts-terminal optgroup option")].map((o) => o.value).find((v) => v !== "JetBrains Mono")');
  assert.ok(consoleFont, 'в системе нет второго моноширинного шрифта');
  assert.equal(await pickFont('terminal', consoleFont), consoleFont);
  assert.equal(await pickFont('tree', 'JetBrains Mono'), 'JetBrains Mono');
  await waitFor('шрифт консоли сменился', async () => (await familyOf('.xterm-rows')).replaceAll('"', '').startsWith(consoleFont));
  assert.match(await familyOf('#tree'), /^"JetBrains Mono"/);
  assert.equal(await familyOf('#history'), treeFont, 'шрифт дерева достался списку сессий');
  assert.equal(await ev('localStorage.getItem("cyborg.font.terminal")'), consoleFont);
  await ev('document.querySelector("#fonts-reset").click()');
  await waitFor('шрифт консоли по умолчанию', async () => /^"?JetBrains Mono/.test(await familyOf('.xterm-rows')));
  assert.equal(await familyOf('#tree'), treeFont);
  await closeSettings(ev);
  log('шрифты: вложенный JetBrains Mono, выбор для консоли и дерева, возврат к умолчанию');

  // Окружение: значение выражения из хранилища секретов видно новой сессии, прежние вкладки помечены устаревшими.
  mkdirSync(join(base, 'pass', 'smoke'), { recursive: true });
  writeFileSync(join(base, 'pass', 'smoke', 'token'), 'smoke-secret\n');
  const staleBefore = await ev('document.querySelectorAll("#session-list .env-stale").length');
  assert.equal(staleBefore, 0, 'вкладка помечена устаревшей до смены окружения');
  await openSettings(mainEv, ev, 'env');
  await ev('(() => { document.querySelector("#env-new-name").value = "SMOKE_ENV"; document.querySelector("#env-add").click(); })()');
  await waitFor('переменная появилась в окне', async () => /SMOKE_ENV/.test(await text('#env-body')));
  const envView = await ev('window.cyborg.envSave([{ name: "SMOKE_ENV", candidates: [{ kind: "literal", value: "smoke-value" }, { kind: "expr", command: "pass show smoke/token" }] }])');
  const exprId = envView.vars[0].candidates[1].id;
  assert.deepEqual(await ev(`window.cyborg.envSelect("SMOKE_ENV", ${JSON.stringify(exprId)})`), { ok: true });
  assert.equal(await ev('window.cyborg.envReveal("SMOKE_ENV")'), 'smoke-secret', 'значение выражения не вычислено');
  assert.ok(!readFileSync(join(userData, 'env-vars.json'), 'utf8').includes('smoke-secret'), 'значение выражения попало на диск');
  await waitFor('прежняя вкладка помечена устаревшей', async () => (await ev('document.querySelectorAll("#session-list .env-stale").length')) >= 1);
  await closeSettings(ev);
  // Ускоритель меню CDP-нажатием не сработать: проверяем, что оба назначены.
  const accelerator = (label) => mainEv(`process.mainModule.require('electron').Menu.getApplicationMenu().items.find((i) => i.label === ${JSON.stringify(settingsMenu)}).submenu.items.find((i) => i.label === ${JSON.stringify(label)}).accelerator`);
  assert.deepEqual([await accelerator('Настройки…'), await accelerator('Настройки: окружение')], ['CmdOrCtrl+,', 'CmdOrCtrl+Shift+E']);
  await openSettings(mainEv, ev, 'env');
  await waitFor('переменные показаны', async () => /SMOKE_ENV/.test(await text('#env-body')));
  assert.equal(await ev('document.querySelectorAll("#env-body .env-var[data-name=SMOKE_ENV]").length'), 1, 'при открытии нет карточки переменной из файла');
  const revealButton = 'document.querySelector("#env-body .env-var[data-name=SMOKE_ENV] button[aria-label=\\"Показать значение\\"]")';
  await waitFor('кнопка «Показать значение»', async () => (await ev(`!!${revealButton}`)) === true);
  await ev(`${revealButton}.click()`);
  await waitFor('значение раскрыто', async () => /smoke-secret/.test(await text('#env-body .env-value')));
  await ev('document.querySelector("#settings-tab-general").click(); document.querySelector("#settings-tab-env").click()');
  await waitFor('переменные показаны снова', async () => (await ev(`!!${revealButton}`)) === true);
  assert.equal(await ev('document.querySelectorAll("#env-body .env-value").length'), 0, 'раскрытое значение пережило смену раздела');
  await ev(`${revealButton}.click()`);
  await waitFor('значение раскрыто снова', async () => /smoke-secret/.test(await text('#env-body .env-value')));
  await closeSettings(ev);
  await ev('(async () => { const view = await window.cyborg.envView(); await window.cyborg.envSave([...view.vars.map((v) => ({ name: v.name, candidates: v.candidates })), { name: "SMOKE_ENV2", candidates: [] }]); })()');
  // На macOS ускорители меню ловит NSMenu, а sendInputEvent идёт мимо него: там проверено назначение сочетаний выше.
  if (!mac) {
    const press = (keyCode, modifiers) =>
      mainEv(`(() => { const w = process.mainModule.require('electron').BrowserWindow.getAllWindows()[0]; const e = { keyCode: '${keyCode}', modifiers: ${JSON.stringify(modifiers)} }; w.webContents.sendInputEvent({ type: 'rawKeyDown', ...e }); w.webContents.sendInputEvent({ type: 'keyUp', ...e }); })()`);
    for (const [key, modifiers, section] of [[',', ['control'], 'general'], ['E', ['control', 'shift'], 'env']]) {
      await press(key, modifiers);
      await waitFor(`настройки по сочетанию: ${section}`, () => ev(`document.querySelector("#settings-dialog").open && !document.querySelector("#settings-${section}").hidden`));
      await closeSettings(ev);
    }
  }
  await openSettings(mainEv, ev, 'env');
  await waitFor('переменная, добавленная при закрытом окне, показана при открытии', async () => (await ev('document.querySelectorAll("#env-body .env-var[data-name=SMOKE_ENV2]").length')) === 1);
  assert.equal(await ev('document.querySelectorAll("#env-body .env-var[data-name=SMOKE_ENV]").length'), 1, 'нет карточки переменной');
  assert.equal(await ev('document.querySelectorAll("#env-body .env-value").length'), 0, 'раскрытое значение пережило закрытие окна');
  assert.equal(await ev('document.querySelectorAll("#env-body .env-var[data-name=SMOKE_ENV] input[type=radio]").length'), 2, 'у кандидатов переменной нет отметок выбора');
  await ev('document.querySelector("#env-body .env-var[data-name=SMOKE_ENV] input[type=radio]").click()');
  await waitFor('отметка выбрала литерал', async () => (await ev('window.cyborg.envReveal("SMOKE_ENV")')) === 'smoke-value');
  // Смена выбора прячет раскрытое значение; у литерала показа нет - он виден в поле.
  await waitFor('раскрытое значение убрано сменой выбора', async () => (await ev('document.querySelectorAll("#env-body .env-value").length')) === 0);
  assert.equal(await ev(`!!${revealButton}`), false, 'у литерала есть показ значения');
  await ev('(() => { const f = document.querySelector("#env-body .env-var[data-name=SMOKE_ENV] input[aria-label=\\"Значение SMOKE_ENV\\"]"); f.value = "smoke-value-2"; f.dispatchEvent(new Event("change")); })()');
  await waitFor('правка литерала дошла до процессов', async () => (await ev('window.cyborg.envReveal("SMOKE_ENV")')) === 'smoke-value-2');
  await ev('[...document.querySelectorAll("#env-body .env-var[data-name=SMOKE_ENV] button")].find((b) => b.textContent === "+ значение").click()');
  await waitFor('строка нового значения', async () => (await ev('!!document.querySelector("#env-body .env-var[data-name=SMOKE_ENV] .env-add input")')) === true);
  await ev('(() => { const f = document.querySelector("#env-body .env-var[data-name=SMOKE_ENV] .env-add input"); f.value = "smoke-value-3"; f.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })); })()');
  await waitFor('«+ значение» добавило кандидата', async () => (await ev('document.querySelectorAll("#env-body .env-var[data-name=SMOKE_ENV] input[type=radio]").length')) === 3);
  await ev('(async () => { const view = await window.cyborg.envView(); await window.cyborg.envSelect("SMOKE_ENV", view.vars[0].candidates[1].id); })()');
  const prelaunchField = 'document.querySelector("#env-prelaunch-command")';
  assert.equal(await ev('document.querySelector("#env-prelaunch").hidden'), false, 'у выбранного проекта нет команды перед запуском');
  await ev('document.querySelector("#env-prelaunch-direnv").click()');
  await waitFor('кнопка direnv подставила команду', async () => /direnv export/.test(await ev(`${prelaunchField}.value`)));
  await ev(`(() => { const f = ${prelaunchField}; f.value = 'export SMOKE_PRE="pre-$SMOKE_ENV"'; f.dispatchEvent(new Event("change")); })()`);
  await waitFor('команда перед запуском сохранена', async () => existsSync(join(userData, 'session-prelaunch.json')) && readFileSync(join(userData, 'session-prelaunch.json'), 'utf8').includes('SMOKE_PRE'));
  await closeSettings(ev);
  const envTabs = await tabs();
  await combo(commandModifier | SHIFT, 'N', 'KeyN', 78);
  await waitFor('вкладка новой сессии', async () => (await tabs()) === envTabs + 1);
  // На невысоком окне macOS прокрутка к началу не всегда доходит до строки ready: годится и следующая за ней ARGS.
  await waitFor('новая сессия запущена', async () => /fake-claude ready|ARGS: --settings/.test(await terminalText()));
  await send('Input.insertText', { text: 'env SMOKE_ENV' });
  await combo(0, 'Enter', 'Enter', 13);
  await waitFor('новая сессия видит выбранное значение', async () => (await visibleTerminal()).replace(/\s+/g, '').includes('envvalSMOKE_ENV=[smoke-secret]'));
  await send('Input.insertText', { text: 'env SMOKE_PRE' });
  await combo(0, 'Enter', 'Enter', 13);
  await waitFor('новая сессия видит переменную команды перед запуском', async () => (await visibleTerminal()).replace(/\s+/g, '').includes('envvalSMOKE_PRE=[pre-smoke-secret]'));
  // Без подтверждения - как у чужого воркспейса с тем же номером проекта; системное окно в xvfb не нажать, ответ «Запустить без команды» подставлен.
  await mainEv(`(() => {
    const { dialog } = process.mainModule.require('electron');
    globalThis.__prelaunch = { box: dialog.showMessageBox, asked: [] };
    dialog.showMessageBox = async (w, o) => { globalThis.__prelaunch.asked.push((o ?? w).detail); return { response: 2, checkboxChecked: false }; };
    return 1;
  })()`);
  const askedPrelaunch = () => mainEv('JSON.stringify(globalThis.__prelaunch.asked)').then(JSON.parse);
  const approvalsFile = join(userData, 'prelaunch-approvals.json');
  assert.ok(existsSync(approvalsFile) && !readFileSync(approvalsFile, 'utf8').includes('SMOKE_PRE'), 'подтверждение не записано либо хранит текст команды');
  rmSync(approvalsFile);
  for (const launch of ['первый', 'повторный']) {
    const before = await tabs();
    await combo(commandModifier | SHIFT, 'N', 'KeyN', 78);
    await waitFor('вкладка сессии после вопроса о команде', async () => (await tabs()) === before + 1);
    await waitFor('сессия после вопроса запущена', async () => /fake-claude ready|ARGS: --settings/.test(await terminalText()));
    await send('Input.insertText', { text: 'env SMOKE_PRE' });
    await combo(0, 'Enter', 'Enter', 13);
    await waitFor(`${launch} запуск без команды`, async () => (await visibleTerminal()).replace(/\s+/g, '').includes('envvalSMOKE_PRE=[UNSET]'));
    assert.equal((await askedPrelaunch()).length, 1, `${launch} запуск: вопрос о команде задан не один раз`);
  }
  assert.match((await askedPrelaunch())[0], /Команда: export SMOKE_PRE[\s\S]*Воркспейс: [\s\S]*Репозитории:/);
  await mainEv("(() => { process.mainModule.require('electron').dialog.showMessageBox = globalThis.__prelaunch.box; return 1; })()");
  log('окружение: команда перед запуском Claude и вопрос о ней в неподтверждённом месте, окно, выбор значения выражения, пометка прежних вкладок, значение в новой сессии, не на диске');

  await terminate(app, () => stderrOfMain());
  assert.ok(!existsSync(`${legacyFile}.lock`), 'замок остался после SIGTERM');
  log('SIGTERM снял замок');
  await firstRun();
  await historyBulk();
  await markdownEdit();
  await telegram();
}

// Первый запуск с пустым userData: окно создания воркспейса, «Отмена», «Создать…» из меню, файл, «Недавние», замок, настройки в своей сессии.
async function firstRun() {
  const freshData = join(base, 'userdata-first');
  rmSync(join(repo, '.cyborg'), { recursive: true, force: true });
  const wsFile = join(base, 'team.cyws');
  mkdirSync(freshData);
  const started = await launch(freshData);
  extraApps.push(started.proc);
  const mainEv = (await cdp(started.inspect)).ev;
  const firstPage = await waitFor('страница окна первого запуска', async () => (await started.pages())[0]);
  let { ev } = await cdp(firstPage.webSocketDebuggerUrl);
  const opened = () => ev('document.querySelector("#workspace-dialog").open');
  await waitFor('окно первого запуска открыто само', opened);
  assert.equal(await ev('document.querySelector("#workspace-create").disabled'), true, '«Создать» доступна без данных');
  await ev('document.querySelector("#workspace-cancel").click()');
  await waitFor('«Отмена» закрыла окно', async () => !(await opened()));
  assert.match(await ev('document.title'), new RegExp(`^Cyborg v\\.${versionRe}$`), 'заголовок пустого Cyborg');
  assert.match(await text0(ev, '#empty'), /Воркспейс не открыт/, 'нет подсказки пустого Cyborg');
  assert.equal(await mainEv('process.mainModule.require("electron").Menu.getApplicationMenu().getMenuItemById("project-new").enabled'), false, '«Новый проект» доступен без воркспейса');
  log('первый запуск: окно создания, «Отмена» оставляет пустой Cyborg');

  await openSettings(mainEv, ev, 'env');
  await waitFor('сказано, почему нет команды перед запуском', () => ev('!document.querySelector("#env-prelaunch-none").hidden && document.querySelector("#env-prelaunch").hidden'));
  await ev('document.querySelector("#settings-tab-cyborg").click()');
  assert.match(await text0(ev, '#cyborg-page-state'), /Воркспейс не открыт/);
  await ev('document.querySelector("#settings-tab-hosts").click()');
  await waitFor('сказано, почему нет места на хостах', async () => (await text0(ev, '#hosts-disk')).trim());
  await closeSettings(ev);
  log('настройки без воркспейса: окно открывается, недоступное объяснено');

  await clickMenu(mainEv, 'Создать…');
  await waitFor('«Создать…» открыло то же окно', opened);
  const fill = (selector, value) => ev(`(() => { const e = document.querySelector(${JSON.stringify(selector)}); e.value = ${JSON.stringify(value)}; e.dispatchEvent(new Event('input', { bubbles: true })); })()`);
  await fill('#workspace-name', 'Команда');
  assert.equal(await ev('document.querySelector("#workspace-file").value'), `${homedir()}/Команда.cyws`, 'файл по умолчанию не следует за именем');
  await fill('#workspace-file', wsFile);
  await fill('#workspace-project', 'Основной');
  assert.equal(await ev('document.querySelector("#workspace-create").disabled'), true, '«Создать» доступна без репозитория');
  // Диалог выбора каталога главного процесса подменяется: настоящий окном ОС прогон не провести.
  await mainEv(`process.mainModule.require('electron').dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [${JSON.stringify(repo)}] })`);
  await ev('document.querySelector("#workspace-add-repo").click()');
  await waitFor('репозиторий в списке окна', async () => /repo/.test(await text0(ev, '#workspace-repos')));
  assert.equal(await ev('document.querySelector("#workspace-create").disabled'), false, '«Создать» недоступна при полных данных');
  // «Создать» пересоздаёт окно: старое уничтожается сразу после ответа главного процесса, и ответ на сам вызов DevTools может не дойти.
  // Клик откладывается, чтобы вызов вернулся до него.
  await ev('setTimeout(() => document.querySelector("#workspace-create").click(), 0); 0');
  const pageAfter = await waitFor('окно воркспейса пересоздано', async () => {
    const pages = await started.pages();
    return pages.length === 1 && pages[0].id !== firstPage.id ? pages[0] : null;
  });
  ({ ev } = await cdp(pageAfter.webSocketDebuggerUrl));
  await waitFor('проект в новом окне', async () => /Основной/.test(await text0(ev, '#project-select')));
  const newTitle = await ev('document.title');
  assert.match(newTitle, new RegExp(`^team - Основной - Cyborg v\\.${versionRe}`), `заголовок: воркспейс, проект, приложение; получено «${newTitle}»`);
  assert.equal((await started.pages()).length, 1, 'после создания не одно окно');
  const written = JSON.parse(readFileSync(wsFile, 'utf8'));
  assert.equal(written.projects.length, 1);
  assert.deepEqual(written.projects[0].repos, [repo]);
  assert.equal(written.lastProjectId, written.projects[0].id);
  assert.deepEqual(JSON.parse(readFileSync(join(freshData, 'recent-workspaces.json'), 'utf8')), { recent: [wsFile] });
  const lockPid = Number(readFileSync(`${wsFile}.lock`, 'utf8'));
  assert.ok(lockPid > 0 && (process.kill(lockPid, 0), true), 'в замке нет pid живого процесса');
  assert.equal(await ev('document.querySelector("#project-delete") !== null'), true);
  log('первый запуск: «Создать» пишет файл, открывает воркспейс в этом окне, «Недавние», замок');

  await ev('localStorage.setItem("cyborg.fontSize", "15")');
  await openSettings(mainEv, ev, 'general');
  await ev('document.querySelector("#notifications-enabled").click()');
  await closeSettings(ev);
  await terminate(started.proc);
  assert.ok(!existsSync(`${wsFile}.lock`), 'замок остался после SIGTERM');
  assert.ok(readdirSync(join(freshData, 'workspaces')).length === 1, 'нет каталога сессии воркспейса');

  // Перезапуск с --workspace и относительным путём: те же проекты и прежний размер шрифта из сессии воркспейса.
  const again = await launch(freshData, ['--workspace=team.cyws'], base);
  extraApps.push(again.proc);
  ({ ev } = await cdp((await waitFor('страница после перезапуска', async () => (await again.pages())[0])).webSocketDebuggerUrl));
  await waitFor('проект после перезапуска', async () => /Основной/.test(await text0(ev, '#project-select')));
  assert.equal(await ev('localStorage.getItem("cyborg.fontSize")'), '15', 'настройки интерфейса не пережили перезапуск воркспейса');
  await openSettings((await cdp(again.inspect)).ev, ev, 'general');
  assert.equal(await ev('document.querySelector("#notifications-enabled").checked'), false, 'выключенные уведомления не пережили перезапуск');
  await closeSettings(ev);
  await terminate(again.proc);
  assert.ok(!existsSync(`${wsFile}.lock`), 'замок остался после второго выхода');
  log('--workspace: относительный путь, проекты и настройки интерфейса пережили перезапуск');

  // Несуществующий файл: пустой перечень, а файл (и замок) не создаются стартом.
  const missingFile = join(base, 'typo.cyws');
  const missing = await launch(freshData, [`--workspace=${missingFile}`], base);
  extraApps.push(missing.proc);
  ({ ev } = await cdp((await waitFor('страница с несуществующим файлом', async () => (await missing.pages())[0])).webSocketDebuggerUrl));
  await waitFor('пустой перечень проектов', async () => /Нет проектов/.test(await text0(ev, '#project-select')));
  await sleep(1500);
  assert.ok(!existsSync(missingFile), 'старт на несуществующий файл создал его');
  await terminate(missing.proc);
  log('--workspace на несуществующий файл: файл не создаётся');
}

// Вкладка «Сессии» с подставным HOME: журналы Claude Code читаются из ~/.claude/projects, настоящий каталог смоук не трогает.
async function historyBulk() {
  const home = join(base, 'history-home');
  const journals = join(home, '.claude', 'projects', repo.replace(/[^a-zA-Z0-9]/g, '-'));
  mkdirSync(journals, { recursive: true });
  const ids = [1, 2, 3, 4, 5].map((n) => `0000000${n}-0000-4000-8000-000000000000`);
  const now = Date.now() / 1000;
  ids.forEach((id, i) => {
    const file = join(journals, `${id}.jsonl`);
    writeFileSync(file, `${JSON.stringify({ type: 'user', entrypoint: 'cli', message: { content: `сессия ${i + 1}` } })}\n`);
    utimesSync(file, now - i * 60, now - i * 60);
  });
  const data = join(base, 'userdata-history');
  mkdirSync(data);
  writeFileSync(join(data, 'projects.json'), JSON.stringify({ projects: [{ id: 'h1', name: 'History', description: '', repos: [repo], trackers: { github: false, gitlab: false } }], lastProjectId: 'h1' }));
  const started = await launch(data, [], root, { HOME: home });
  extraApps.push(started.proc);
  const page = await waitFor('страница окна истории', async () => (await started.pages())[0]);
  const { send, ev } = await cdp(page.webSocketDebuggerUrl);
  await waitFor('проект History', async () => /History/.test(await text0(ev, '#project-select')));
  await ev('document.querySelector("#side-history").click()');
  await waitFor('пять прошлых сессий', async () => (await ev('document.querySelectorAll(".history-item").length')) === 5);
  assert.equal(await ev('[...document.querySelectorAll(".history-title")].map((e) => e.textContent).join()'), 'сессия 1,сессия 2,сессия 3,сессия 4,сессия 5', 'порядок сессий');
  const click = async (selector, index, modifiers = 0) => {
    const { x, y } = await ev(`(() => { const r = document.querySelectorAll(${JSON.stringify(selector)})[${index}].getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, modifiers });
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1, modifiers });
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1, modifiers });
  };
  const state = () =>
    ev('({ bar: !document.querySelector(".history-bar").hidden, count: document.querySelector(".history-count").textContent, marks: [...document.querySelectorAll(".history-item")].map((e) => (e.getAttribute("aria-selected") === "true" ? 1 : 0)).join("") })');
  const tabs = () => ev('document.querySelectorAll("#session-list > *").length');
  const tabsBefore = await tabs();
  assert.deepEqual(await state(), { bar: false, count: 'Выбрано: 0', marks: '00000' }, 'выделение до щелчков');

  await click('.history-item', 1, commandModifier);
  await click('.history-item', 3, SHIFT);
  assert.deepEqual(await state(), { bar: true, count: 'Выбрано: 3', marks: '01110' }, 'Ctrl+клик и Shift+клик: диапазон 2..4');
  await click('.history-item', 0);
  assert.equal((await state()).marks, '11110', 'клик при выделении выделяет, а не продолжает');
  await click('.history-check', 0);
  assert.equal((await state()).marks, '01110', 'флажок снимает выделение');
  assert.equal(await tabs(), tabsBefore, 'клик при выделении открыл сессию');

  await ev('window.__asked = []; window.confirm = (q) => (window.__asked.push(q), true)');
  await ev('[...document.querySelectorAll(".history-bar button")].find((b) => b.textContent === "Удалить").click()');
  await waitFor('остались две сессии', async () => (await ev('document.querySelectorAll(".history-item").length')) === 2);
  assert.deepEqual(await ev('window.__asked'), ['Удалить 3 сессии? Журналы будут стёрты, продолжить эти сессии станет нельзя.'], 'одно подтверждение на пачку');
  assert.deepEqual(readdirSync(journals).sort(), [`${ids[0]}.jsonl`, `${ids[4]}.jsonl`], 'стёрты не те журналы');
  assert.deepEqual(await state(), { bar: false, count: 'Выбрано: 0', marks: '00' }, 'выделение после удаления');
  log('сессии: Ctrl+клик, Shift+клик, флажок, одно подтверждение и удаление выделенных');

  await click('.history-item', 1, commandModifier);
  assert.equal((await state()).bar, true, 'нет полосы выделения');
  await ev('[...document.querySelectorAll(".history-bar button")].find((b) => b.textContent === "Отмена").click()');
  assert.deepEqual(await state(), { bar: false, count: 'Выбрано: 0', marks: '00' }, '«Отмена» не сняла выделение');

  const titles = () => ev('[...document.querySelectorAll(".history-item:not([hidden]) .history-title")].map((e) => e.textContent).join()');
  await click('.history-star', 1);
  await waitFor('избранная сессия встала первой', async () => (await titles()) === 'сессия 5,сессия 1');
  assert.deepEqual(JSON.parse(readFileSync(join(data, 'session-favorites.json'), 'utf8')), { h1: [ids[4]] }, 'отметка не записана в userData');
  assert.equal(await tabs(), tabsBefore, 'звезда открыла сессию');
  const filterBy = (q) => ev(`(() => { const f = document.querySelector(".history-filter"); f.value = ${JSON.stringify(q)}; f.dispatchEvent(new Event("input")); })()`);
  await filterBy('СЕССИЯ 1');
  assert.equal(await titles(), 'сессия 1', 'отбор по заголовку');
  await filterBy('нет такой');
  assert.equal(await titles(), '', 'отбор без совпадений');
  assert.equal(await ev('[...document.querySelectorAll("#history .history-note")].some((n) => !n.hidden && n.textContent === "Ничего не найдено")'), true, 'нет пометки «Ничего не найдено»');
  await filterBy('');
  await click('.history-star', 0);
  await waitFor('звезда снята', async () => (await titles()) === 'сессия 1,сессия 5');
  log('сессии: звезда ставит сессию первой и пишется в userData, поиск отбирает по заголовку');
  await click('.history-item', 0);
  await waitFor('клик без выделения продолжил сессию', async () => (await tabs()) === tabsBefore + 1);
  log('сессии: «Отмена» снимает выделение, клик без выделения продолжает сессию');
  await terminate(started.proc, started.stderr);
}

// Markdown в просмотрщике: рендер без скриптов и сети, ссылка на файл, правка по кнопке, Ctrl/Cmd+S, конфликт с диском.
async function markdownEdit() {
  const docs = join(base, 'md-repo');
  mkdirSync(docs);
  const readme = join(docs, 'README.md');
  writeFileSync(
    readme,
    '# Заголовок\n\n[к разделу](#второй-раздел) [другой](other.md)\n\n![сеть](https://example.com/p.png) ![локальная](pic.png)\n\n<img src="x" onerror="window.__xss = 1"><script>window.__xss = 2</script>\n\n- [x] сделано\n\n## Второй раздел\n',
  );
  writeFileSync(join(docs, 'other.md'), '# Другой\n');
  git(docs, 'init', '-q', '-b', 'main');
  git(docs, 'add', '-A');
  git(docs, 'commit', '-q', '-m', 'docs');
  const data = join(base, 'userdata-md');
  mkdirSync(data);
  writeFileSync(join(data, 'projects.json'), JSON.stringify({ projects: [{ id: 'm1', name: 'Docs', description: '', repos: [docs], trackers: { github: false, gitlab: false } }], lastProjectId: 'm1' }));
  const started = await launch(data);
  extraApps.push(started.proc);
  const page = await waitFor('страница окна Markdown', async () => (await started.pages())[0]);
  const { send, ev } = await cdp(page.webSocketDebuggerUrl);
  const openRow = (file) => ev(`[...document.querySelectorAll('#tree .row.file')].find((r) => r.title === ${JSON.stringify(file)}).click()`);
  const h1 = () => text0(ev, '#file-preview .md-view h1');
  await waitFor('README.md в дереве', async () => /README\.md/.test(await text0(ev, '#tree')));
  await openRow(readme);
  await waitFor('отрендеренный README', async () => (await h1()) === 'Заголовок');
  const rendered = await ev(`(() => {
    const view = document.querySelector('#file-preview .md-view');
    const imgs = [...view.querySelectorAll('img')];
    return {
      scripts: view.querySelectorAll('script').length,
      handlers: imgs.filter((i) => i.hasAttribute('onerror')).length,
      xss: window.__xss ?? null,
      remote: imgs.filter((i) => i.classList.contains('md-blocked') && !i.hasAttribute('src')).length,
      local: imgs.map((i) => i.getAttribute('src') ?? '').filter((s) => s.startsWith('file://') && s.endsWith('/md-repo/pic.png')).length,
      anchor: view.querySelector('h2').id,
      task: view.querySelector('input[type=checkbox]').disabled,
      buttons: [...document.querySelectorAll('#file-preview .file-actions button')].map((b) => b.textContent).join(),
    };
  })()`);
  assert.deepEqual(rendered, { scripts: 0, handlers: 0, xss: null, remote: 1, local: 1, anchor: 'md-второй-раздел', task: true, buttons: 'Править' }, 'рендер Markdown');
  await ev(`[...document.querySelectorAll('#file-preview .md-view a')].find((a) => a.textContent === 'другой').click()`);
  await waitFor('ссылка открыла other.md', async () => (await h1()) === 'Другой');
  log('Markdown: рендер без скриптов и картинок из сети, якоря заголовков, ссылка открывает файл');

  await openRow(readme);
  await waitFor('README снова', async () => (await h1()) === 'Заголовок');
  const action = (label) => ev(`[...document.querySelectorAll('#file-preview .file-actions button')].find((b) => b.textContent === ${JSON.stringify(label)}).click()`);
  const state = () =>
    ev(`({ editor: document.querySelectorAll('#file-preview .monaco-editor').length, unsaved: !document.querySelector('#file-preview .file-unsaved')?.hidden, save: document.querySelector('#file-preview .file-actions button.primary')?.disabled === false })`);
  const focused = () => ev(`!!document.activeElement?.closest('#file-preview .monaco-editor')`);
  await action('Править');
  await waitFor('редактор правки', async () => (await state()).editor === 1);
  assert.deepEqual(await state(), { editor: 1, unsaved: false, save: false }, 'правка до ввода');
  await waitFor('фокус в редакторе', focused);
  await send('Input.insertText', { text: 'Правка. ' });
  assert.deepEqual(await state(), { editor: 1, unsaved: true, save: true }, 'правка после ввода');
  const k = { key: 's', code: 'KeyS', windowsVirtualKeyCode: 83, modifiers: commandModifier };
  await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...k });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', ...k });
  await waitFor('Ctrl/Cmd+S записал файл', () => readFileSync(readme, 'utf8').startsWith('Правка. # Заголовок'));
  await waitFor('после сохранения правка чистая', async () => (await state()).unsaved === false);
  log('Markdown: «Править», ввод, Ctrl/Cmd+S пишет файл на диск');

  writeFileSync(readme, '# Сессия переписала\n');
  await send('Input.insertText', { text: 'Ещё. ' });
  await ev('window.__asked = []; window.__answers = [false, false]; window.confirm = (q) => (window.__asked.push(q), window.__answers.shift() ?? false)');
  await action('Сохранить');
  await waitFor('вопрос о конфликте', async () => (await ev('window.__asked.length')) === 2);
  assert.match(await ev('window.__asked[0]'), /изменён на диске после начала правки/, 'нет вопроса о конфликте');
  assert.equal(readFileSync(readme, 'utf8'), '# Сессия переписала\n', 'конфликт перезаписал файл без согласия');
  assert.equal((await state()).unsaved, true, 'правка потеряна при отказе');
  await ev('window.__answers = [true]');
  await action('Сохранить');
  await waitFor('перезапись по согласию', () => readFileSync(readme, 'utf8').startsWith('Правка. Ещё. # Заголовок'));
  log('Markdown: файл изменён на диске - вопрос, без согласия не перезаписан, с согласием перезаписан');

  await action('Готово');
  await waitFor('просмотр после правки', async () => (await state()).editor === 0 && /Правка\. Ещё\./.test(await text0(ev, '#file-preview .md-view')));
  const buttons = () => ev(`[...document.querySelectorAll('#file-preview .file-actions button')].map((b) => b.textContent).join()`);
  await waitFor('кнопка сравнения у изменённого против HEAD', async () => (await buttons()) === 'Сравнение,Править');
  await action('Сравнение');
  await waitFor('сравнение с HEAD', () => ev(`!!document.querySelector('#file-preview .monaco-diff-editor') && !document.querySelector('#file-preview .md-view')`));
  assert.equal(await buttons(), 'Документ,Править', 'кнопки в сравнении');
  await action('Документ');
  await waitFor('документ после сравнения', () => ev(`!document.querySelector('#file-preview .monaco-diff-editor') && !!document.querySelector('#file-preview .md-view h2')`));
  log('Markdown: изменённый против HEAD переключается между документом и сравнением');
  await action('Править');
  await waitFor('редактор правки снова', async () => (await state()).editor === 1);
  await waitFor('фокус в редакторе снова', focused);
  await send('Input.insertText', { text: 'Брошено. ' });
  await ev('window.__asked = []; window.__answers = [false]');
  await ev(`document.querySelector('#file-preview .file-header .close').click()`);
  assert.match(await ev('window.__asked[0] ?? ""'), /несохранённая правка/, 'закрытие не спросило о правке');
  assert.equal(await ev(`document.querySelector('#file-preview').classList.contains('active')`), false, 'просмотр не закрыт');
  await sleep(300);
  assert.ok(!readFileSync(readme, 'utf8').includes('Брошено.'), 'отброшенная правка записана');
  log('Markdown: закрытие с несохранённой правкой спрашивает, отказ её отбрасывает');
  await terminate(started.proc, started.stderr);
}

// Окно «Telegram»: Bot API и хранилище секретов подменяются в главном процессе, в сеть проба не ходит.
async function telegram() {
  const token = '123456789:SMOKEsmokeSMOKEsmokeSMOKEsmokeSMOKE';
  const data = join(base, 'userdata-telegram');
  mkdirSync(data);
  const tracked = join(base, 'repo-tracked');
  mkdirSync(tracked);
  git(tracked, 'init', '-q', '-b', 'main');
  git(tracked, 'commit', '-q', '--allow-empty', '-m', 'init');
  git(tracked, 'remote', 'add', 'origin', 'https://github.com/acme/demo.git');
  const projects = [
    { id: 't1', name: 'Tele', description: '', repos: [repo], trackers: { github: false, gitlab: false } },
    { id: 't2', name: 'Code', description: '', repos: [tracked], trackers: { github: true, gitlab: false } },
  ];
  writeFileSync(join(data, 'projects.json'), JSON.stringify({ projects, lastProjectId: 't1' }));
  writeFileSync(join(data, 'commands.json'), JSON.stringify([{ label: 'Сделай PR', text: 'сделай PR', hotkey: 'F2' }]));
  // Распознавание «установлено»: файлы нужного размера, движок отвечает готовым текстом и падает, если Opus не стал звуком.
  const speech = join(data, 'speech');
  mkdirSync(speech);
  writeFileSync(join(speech, 'tinyasr-1aeee83.wasm'), fakeEngine({ words: [{ text: 'голос' }, { text: 'из' }, { text: 'телефона' }], size: 1_082_719, samples: 15_000 }));
  writeFileSync(join(speech, 'en-ru-uk-92e3cd2.tzf.gz'), fakeGzip(33_400_935));
  writeFileSync(join(speech, 'silero-vad-92e3cd2.onnx.gz'), fakeGzip(1_936_861));
  const started = await launch(data, [], root, { FAKE_GH: 'data', FAKE_GH_ITEMS: '2' });
  extraApps.push(started.proc);
  const mainEv = (await cdp(started.inspect)).ev;
  const page = await waitFor('страница окна', async () => (await started.pages())[0]);
  const { send, ev } = await cdp(page.webSocketDebuggerUrl);
  await waitFor('проект Tele', async () => /Tele/.test(await text0(ev, '#project-select')));
  await mainEv(`(() => {
    const { net, safeStorage } = process.mainModule.require('electron');
    const tg = (globalThis.__tg = { sent: [], updates: [], next: 1, thread: 40, wake: null });
    safeStorage.isEncryptionAvailable = () => true;
    safeStorage.getSelectedStorageBackend = () => 'gnome_libsecret';
    safeStorage.encryptString = (text) => Buffer.from([...Buffer.from(text)].map((b) => b ^ 0x5a));
    safeStorage.decryptString = (data) => Buffer.from([...data].map((b) => b ^ 0x5a)).toString();
    const answer = async (method, body) => {
      if (method === 'getMe') return { id: 5, is_bot: true, first_name: 'Smoke', username: 'smoke_bot', has_topics_enabled: true };
      if (method === 'createForumTopic') return { message_thread_id: ++tg.thread, name: body.name };
      if (method === 'sendMessage') return tg.sent.push(body), { message_id: 1000 + tg.sent.length };
      if (method === 'editMessageText') return tg.sent.push(body), true;
      if (method === 'getFile') return { file_path: 'voice/file_1.oga' };
      if (method !== 'getUpdates') return true;
      if (!tg.updates.some((u) => u.update_id >= body.offset) && body.timeout) await new Promise((r) => ((tg.wake = r), setTimeout(r, 2000)));
      return tg.updates.filter((u) => u.update_id >= body.offset);
    };
    const voice = Buffer.from('${readFileSync(join(root, 'fixtures', 'voice.oga')).toString('base64')}', 'base64');
    net.fetch = async (url, init) => {
      if (url === 'https://api.telegram.org/file/bot${token}/voice/file_1.oga') return { status: 200, headers: { get: () => null }, arrayBuffer: async () => new Uint8Array(voice).buffer };
      const [, key, method] = /^https:\\/\\/api\\.telegram\\.org\\/bot([^/]+)\\/(\\w+)$/.exec(url);
      const reply = key === '${token}' ? { ok: true, result: await answer(method, JSON.parse(init.body || '{}')) } : { ok: false, error_code: 401, description: 'Unauthorized' };
      return { status: reply.ok ? 200 : 401, headers: { get: () => null }, text: async () => JSON.stringify(reply) };
    };
    tg.say = (text, thread, extra = { text }) => {
      const from = { id: 77, is_bot: false, first_name: 'Проба' };
      tg.updates.push({ update_id: tg.next++, message: { message_id: tg.next, date: Math.floor(Date.now() / 1000), from, chat: { id: 77, type: 'private' }, ...extra, ...(thread ? { message_thread_id: thread, is_topic_message: true } : {}) } });
      tg.wake?.();
    };
    tg.press = (label) => {
      const at = tg.sent.findLastIndex((m) => m.reply_markup?.inline_keyboard?.flat().some((k) => k.text === label));
      const key = tg.sent[at].reply_markup.inline_keyboard.flat().find((k) => k.text === label);
      tg.updates.push({ update_id: tg.next++, callback_query: { id: 'c' + tg.next, from: { id: 77, is_bot: false, first_name: 'Проба' }, data: key.callback_data, message: { message_id: 1001 + at, date: 0, chat: { id: 77, type: 'private' }, message_thread_id: tg.sent[at].message_thread_id } } });
      tg.wake?.();
    };
    return 1;
  })()`);
  await openSettings(mainEv, ev, 'telegram');
  await waitFor('состояние бота', async () => (await text0(ev, '#telegram-state')) === 'не подключён');
  await ev('document.querySelector("#telegram-token").value = "черновик"; document.querySelector("#settings-tab-general").click(); document.querySelector("#settings-tab-telegram").click()');
  assert.equal(await ev('document.querySelector("#telegram-token").value'), '', 'введённый токен пережил смену раздела');
  const connect = async (value) => {
    await ev(`document.querySelector('#telegram-token').value = ${JSON.stringify(value)}; document.querySelector('#telegram-connect').click()`);
  };
  await connect('123456789:WRONGwrongWRONGwrongWRONGwrongWRONG');
  await waitFor('неверный токен назван', async () => /не признал токен/.test(await text0(ev, '#telegram-error')));
  await connect(token);
  const code = await waitFor('код привязки', () => text0(ev, '#telegram-code'));
  assert.match(await text0(ev, '#telegram-state'), /Smoke \(@smoke_bot\): ждёт привязки/);
  assert.equal(await ev('document.querySelector("#telegram-token").value'), '', 'токен остался в поле');
  await mainEv(`globalThis.__tg.say(${JSON.stringify(code)})`);
  await waitFor('человек привязан', async () => /Проба, идентификатор 77/.test(await text0(ev, '#telegram-owner')));
  await ev('(() => { const e = document.querySelector("#telegram-when"); e.value = "always"; e.dispatchEvent(new Event("change")); })()');
  assert.match(await text0(ev, '#telegram-speech-state'), /^Распознавание установлено/);
  log('Telegram: неверный токен назван, верный показывает бота, привязка по коду');

  await closeSettings(ev);
  await ev('document.querySelector("#new-session").click()');
  const terminal = () => ev('[...document.querySelectorAll(".xterm-rows")].find((e) => e.offsetParent)?.innerText ?? ""');
  // На низком окне (раннер macOS) первые строки вывода уже за верхом: работу сессии проверяет ввод ниже.
  await waitFor('сессия готова', async () => (await terminal()).trim());
  const type = async (line, seen) => {
    await send('Input.insertText', { text: line });
    await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
    await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
    await waitFor(`сессия ответила ${seen}`, async () => (await terminal()).includes(seen));
  };
  await type('perm', 'asking permission');
  const notice = await waitFor('сообщение о ждущей сессии', () => mainEv('globalThis.__tg.sent.find((m) => m.message_thread_id && /ответь в окне Cyborg/.test(m.text))'));
  await type('suggest', 'suggested');
  await mainEv(`globalThis.__tg.say('ответ из телефона', ${notice.message_thread_id})`);
  await waitFor('текст из Telegram в терминале', async () => /ответ из телефона/.test(await terminal()));
  log('Telegram: ожидание сессии пришло в её тему, текст из темы - в сессию');
  await mainEv(`globalThis.__tg.say('', ${notice.message_thread_id}, { voice: { file_id: 'v1', duration: 1 } })`);
  await waitFor('голосовое в терминале', async () => /голос из телефона/.test(await terminal()));
  // Подставной claude приёма не подтверждает: исход любой, но услышанное в нём есть.
  await waitFor('услышанное в исходе', () => mainEv('globalThis.__tg.sent.some((m) => /(Отправлено|Не подтверждено)[^]*голос из телефона/.test(m.text))'));
  log('Telegram: голосовое разобрано, распознано и ушло в сессию');

  await send('Input.insertText', { text: 'hook npm test' });
  await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
  await waitFor('запрос разрешения с кнопками', () => mainEv('globalThis.__tg.sent.some((m) => /npm test/.test(m.text) && m.reply_markup?.inline_keyboard?.flat().some((k) => k.text === "Разрешить"))'));
  await mainEv('globalThis.__tg.press("Разрешить")');
  await waitFor('решение дошло до хука сессии', async () => /hookout: \[.*"behavior":"allow"/.test((await terminal()).replace(/\n/g, '')));
  await waitFor('исход в сообщении', () => mainEv('globalThis.__tg.sent.some((m) => /Разрешено/.test(m.text))'));
  log('Telegram: разрешение дано кнопкой, хук сессии его получил');

  await openSettings(mainEv, ev, 'cyborg');
  await ev('document.querySelector("#cyborg-page-open").click()');
  const own = await cdp((await waitFor('окно «Сессия Cyborg»', async () => (await started.pages()).find((p) => /cyborg\.html$/.test(p.url)))).webSocketDebuggerUrl);
  await waitFor('сессия Cyborg ждёт', async () => /ждёт сообщения/.test(await text0(own.ev, '#cyborg-state')));
  assert.deepEqual(await own.ev('[document.querySelector("#cyborg-enabled").checked, document.querySelector("#cyborg-model").value].join()'), 'true,opus');
  const pageModel = () => ev('document.querySelector("#cyborg-page-model").value');
  assert.equal(await pageModel(), 'opus');
  await own.ev('(() => { const s = document.querySelector("#cyborg-model"); s.value = "sonnet"; s.dispatchEvent(new Event("change")); })()');
  await waitFor('модель из окна сессии видна в настройках', async () => (await pageModel()) === 'sonnet');
  await ev('(() => { const s = document.querySelector("#cyborg-page-model"); s.value = "opus"; s.dispatchEvent(new Event("change")); })()');
  await waitFor('модель из настроек видна в окне сессии', async () => (await own.ev('document.querySelector("#cyborg-model").value')) === 'opus');
  await waitFor('сессия Cyborg снова ждёт', async () => /ждёт сообщения/.test(await text0(own.ev, '#cyborg-state')));
  log('Настройки: модель сессии Cyborg одна и та же в разделе и в её окне');
  await waitFor('вывод в терминале окна', async () => (await text0(own.ev, '.xterm-rows')).trim());
  assert.equal(await own.ev('typeof window.cyborg?.createSession'), 'undefined', 'каналы главного окна видны окну сессии Cyborg');
  // FR-10015: шрифт консоли, выбранный в главном окне, действует и здесь - сразу и после открытия окна заново.
  const ownFont = async (page) => (await page.ev('getComputedStyle(document.querySelector(".xterm-rows")).fontFamily')).replaceAll('"', '');
  assert.match(await ownFont(own), /^JetBrains Mono/);
  await ev('document.querySelector("#settings-tab-general").click()');
  await waitFor('список шрифтов системы', async () => (await ev('document.querySelectorAll("#fonts-tree optgroup").length')) === 2);
  const picked = await ev(`(() => {
    const select = document.querySelector("#fonts-terminal");
    select.value = [...select.querySelectorAll("optgroup option")].map((o) => o.value).find((v) => v !== "JetBrains Mono");
    select.dispatchEvent(new Event("change"));
    document.querySelector("#settings-close").click();
    return select.value;
  })()`);
  assert.ok(picked, 'в системе нет второго моноширинного шрифта');
  await waitFor('шрифт окна сессии Cyborg сменился', async () => (await ownFont(own)).startsWith(picked));
  const tabs = () => ev('document.querySelectorAll("#session-list > .session").length');
  const before = await tabs();
  const call = (tool, args) => mainEv(`globalThis.__tg.say(${JSON.stringify(`cyborg ${tool} ${JSON.stringify(args)}`)})`);
  const told = (re) => mainEv(`globalThis.__tg.sent.filter((m) => !m.message_thread_id).map((m) => m.text).filter((t) => ${re}.test(t)).at(-1)`);
  await call('open_tab', { project: 'Tele', repo, task: 'проверь сборку', reason: 'просьба' });
  const opened = await waitFor('строка об открытой вкладке', () => told(/Открыта вкладка CC\d+/));
  await waitFor('ответ сессии Cyborg в общей теме', () => told(/ответ: сделано/));
  const number = Number(/CC(\d+)/.exec(opened)[1]);
  await waitFor('вкладка с заданием открыта', async () => (await tabs()) > before);
  await call('close_tabs', { ids: [1, number], reason: 'просьба' });
  await waitFor('карточка закрытия', () => told(/Закрыть вкладки/));
  await waitFor('карточка в окне', () => own.ev('document.querySelectorAll(".cyborg-card").length === 1'));
  await mainEv('globalThis.__tg.press("Закрыть")');
  await waitFor('вкладки закрыты', async () => (await tabs()) < before);
  await waitFor('журнал в окне', async () => /Закрыта вкладка/.test(await text0(own.ev, '#cyborg-actions')));
  await waitFor('карточка снята', () => own.ev('document.querySelectorAll(".cyborg-card").length === 0'));
  log('Сессия Cyborg: отвечает в общей теме, открывает вкладку, закрывает по карточке');

  await call('list_mrs', { project: 'Code' });
  await waitFor('названный проект запомнен', async () => /проект Code/.test(await text0(own.ev, '#cyborg-state')));
  await call('take_to_work', { items: ['github:github.com/acme/demo!2'], reason: 'просьба' });
  await waitFor('MR взят в работу', () => told(/Открыта вкладка CC\d+ в Code · repo-tracked: MR demo!2, ревью/));
  await waitFor('вкладка названа по MR', () => ev('[...document.querySelectorAll("#session-list > .session")].some((s) => /MR 2/.test(s.title))'));
  log('Сессия Cyborg: запоминает проект, MR из списка открывает вкладкой на ревью');

  const ownPage = async () => (await started.pages()).find((p) => /cyborg\.html$/.test(p.url));
  await own.ev('window.cyborgWindow.write("слово из окна\\r"); 1');
  await waitFor('ввод в окне дошёл до сессии', async () => /слово из окна/.test(await text0(own.ev, '.xterm-rows')));

  // Кнопки: из Telegram - отказ, из окна - карточка, запись и уведомление с отменой у полосы видимой вкладки.
  const ownText = async () => (await text0(own.ev, '.xterm-rows')).replace(/\s+/g, '');
  await call('add_button', { label: 'Чужая', text: 'x', project: 'Tele', reason: 'просьба' });
  await waitFor('отказ ходу из Telegram', async () => /человекначалсамвокне/.test(await ownText()));
  const cards = () => own.ev('[...document.querySelectorAll(".cyborg-card")].map((c) => c.innerText)');
  assert.deepEqual(await cards(), [], 'ход из Telegram показал карточку кнопки');
  await ev('document.querySelector("#new-session").click()');
  const pane = (selector) => `.workspace-pane.active ${selector}`;
  const bar = () => ev(`[...document.querySelectorAll(${JSON.stringify(pane('.command-button'))})].map((b) => b.firstChild.textContent)`);
  await waitFor('полоса вкладки', async () => (await bar()).includes('Сделай PR'));
  const ask = async (tool, args, yes) => {
    await waitFor('сессия Cyborg свободна', async () => /ждёт сообщения/.test(await text0(own.ev, '#cyborg-state')));
    await own.ev(`window.cyborgWindow.write(${JSON.stringify(`cyborg ${tool} ${JSON.stringify(args)}\r`)}); 1`);
    const [card] = await waitFor('карточка кнопки', async () => ((await cards()).length === 1 ? cards() : null));
    await own.ev(`[...document.querySelectorAll(".cyborg-card button")].find((b) => b.textContent === ${JSON.stringify(yes)}).click()`);
    return card;
  };
  const card = await ask('add_button', { label: 'Забрала', text: 'привет из окна', hotkey: 'F2', project: 'Tele', reason: 'просьба' }, 'Добавить');
  assert.match(card, /Добавить кнопку полосы «Забрала» в проекте Tele\?[^]*F2[^]*привет из окна/);
  await waitFor('кнопка на полосе', async () => (await bar()).includes('Забрала'));
  const announce = () => text0(ev, pane('.command-announce'));
  await waitFor('уведомление о забранном сочетании', async () => /Сессия Cyborg добавила кнопку «Забрала»[^]*Сделай PR/.test(await announce()));
  assert.equal(await ev(`[...document.querySelectorAll(${JSON.stringify(pane('.command-button'))})].find((b) => b.firstChild.textContent === "Забрала").classList.contains("fresh")`), true, 'нет пометки «новая»');
  const announceButton = (label) => ev(`[...document.querySelectorAll(${JSON.stringify(pane('.command-announce button'))})].find((b) => b.textContent === ${JSON.stringify(label)}).click()`);
  await announceButton('Изменить…');
  await waitFor('«Изменить…» открыл окно «Кнопки»', () => ev('document.querySelector("#buttons-dialog").open'));
  await ev('document.querySelector("#buttons-cancel").click()');
  await announceButton('Отменить');
  await waitFor('отмена убрала кнопку', async () => !(await bar()).includes('Забрала'));
  await ask('add_button', { label: 'Соседняя', text: 'x', project: 'Code', reason: 'просьба' }, 'Добавить');
  await waitFor('уведомление о другом проекте', async () => /«Соседняя» в проекте «Code»/.test(await announce()));
  assert.ok(!(await bar()).includes('Соседняя'), 'кнопка чужого проекта попала на полосу');
  assert.deepEqual(readJson(join(tracked, '.cyborg', 'project.json')).commands.map((c) => c.label), ['Соседняя']);
  log('Сессия Cyborg: кнопки из Telegram не правит, из окна - по карточке, в названный проект, с отменой у полосы');

  await own.ev('setTimeout(() => window.close(), 50); 1');
  await waitFor('окно закрыто', async () => !(await ownPage()));
  const strip = (js) => ev(`document.querySelector("#cyborg-tab")${js}`);
  await strip('.click()');
  const again = await cdp((await waitFor('окно открыто снова', ownPage)).webSocketDebuggerUrl);
  await waitFor('разговор на месте', async () => /слово из окна/.test(await text0(again.ev, '.xterm-rows')));
  await waitFor('шрифт у открытого заново окна', async () => (await ownFont(again)).startsWith(picked));
  assert.match(await text0(again.ev, '#cyborg-state'), /ждёт сообщения|работает/, 'закрытие окна остановило сессию');
  log('Сессия Cyborg: закрытие окна её не останавливает, вкладка полосы открывает его снова, разговор и шрифт консоли на месте');

  assert.equal(await again.ev('document.querySelector("#cyborg-hint").offsetParent'), null, 'экран активации виден у включённой');
  await again.ev('document.querySelector("#cyborg-enabled").click()');
  await waitFor('вкладка показывает, что сессия выключена', () => strip('.dataset.level === "off"'));
  await waitFor('экран активации', () => again.ev('!!document.querySelector("#cyborg-start").offsetParent'));
  await again.ev('document.querySelector("#cyborg-start").click()');
  await waitFor('сессия включена и ждёт', () => strip('.dataset.level === "ready"'));
  await waitFor('экран активации убран', () => again.ev('!document.querySelector("#cyborg-start").offsetParent'));
  log('Сессия Cyborg: вкладка полосы показывает состояние, выключенная включается с экрана активации');
  await terminate(started.proc, started.stderr);
  rmSync(speech, { recursive: true, force: true });
  for (const file of readdirSync(data, { recursive: true, withFileTypes: true })) {
    if (file.isFile()) assert.ok(!readFileSync(join(file.parentPath, file.name)).includes(token), `токен открытым текстом в ${file.name}`);
  }
  assert.ok(!existsSync(join(data, 'telegram-bot.lock')), 'замок бота остался после выхода');
}

const settingsMenu = mac ? 'Cyborg' : 'Воркспейс';
const closeSettings = async (ev) => {
  await ev('document.querySelector("#settings-close").click()');
  await waitFor('окно «Настройки» закрыто', async () => !(await ev('document.querySelector("#settings-dialog").open')));
};
const openSettings = async (mainEv, ev, section) => {
  await clickMenu(mainEv, 'Настройки…', settingsMenu);
  await waitFor('окно «Настройки»', () => ev('document.querySelector("#settings-dialog").open'));
  await ev(`document.querySelector("#settings-tab-${section}").click()`);
};

const text0 = (ev, selector) => ev(`document.querySelector(${JSON.stringify(selector)})?.innerText ?? ''`);

try {
  await main();
  log('все проверки пройдены');
} catch (error) {
  console.error(`smoke: ОШИБКА: ${error.message}`);
  process.exitCode = 1;
} finally {
  await cleanup();
  process.exit(process.exitCode ?? 0);
}
