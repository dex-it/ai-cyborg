<!-- >>> dex-auto: flow -->
## Порядок работы

Разработка идёт циклом **Требования -> Разработка -> Фиксация истины**: каждый шаг - трек dex-auto, шаг не начат, пока
не сдан предыдущий. Истина проекта - корпус по `.docs_layout`: единица `approved` обязывает, `review` - черновик до
приёмки человеком; принятое становится требованием следующих задач.

## Сборка и гейты

- Сборка - `npm run build`
- Проверка типов - `npm run typecheck`
- Линтер - нет
- Тесты - `npm test` (node --test, без зависимостей), часть файлов - `npm test -- <часть имени>`; покрытие - `npm run test:coverage`; как писать - раздел «Как писать тесты» в `docs/guide/contributing/tests-ci.md`
- Согласованность корпуса - `npm run check:corpus`; после правки SRS матрицу верификации пересобирает `npm run corpus:matrix`
- Дымовой тест окна - `npm run smoke` (нужен дисплей; на Linux `xvfb-run`); паспорта проекта - `npm run smoke:passport`
- CI - GitHub Actions, `.github/workflows/ci.yml`: сборка, типы, тесты и дымовой тест на macOS и Linux и проверка корпуса для каждого PR и пуша в master

## Карта

- `dist/` - выход сборки esbuild (main.js, preload.js, renderer/), в git не входит
- `docs/` - корпус документации: BRD продукта, ADR, счётчики; адреса в .docs_layout
- `node_modules/` - установленные npm-зависимости, в git не входят
- `package.json` - манифест: скрипты build/start/test/test:coverage/typecheck/smoke/measure/bench/parity/check:corpus/corpus:matrix, postinstall (electron-rebuild для node-pty), main = dist/main.js
- `cyborg` - скрипт запуска из исходников: проверка git, npm и Node 24, `npm install` при смене `package-lock.json`, сборка, Electron; `assets/` - значок приложения и шрифт JetBrains Mono (`fonts/`)
- `scripts/` - build.mjs - сборка трёх бандлов esbuild и копирование статики и Monaco; check-corpus.ts и corpus-lib.ts - проверка корпуса и матрица верификации; test.mjs - общий запуск `src/**/*.test.ts` и `test/*.test.ts` (вторые собирает esbuild во временный каталог), покрытие по `--coverage`; smoke.mjs - дымовой тест окна по DevTools Protocol; measure.mjs - замер загрузки панелей задач и MR на любом проекте воркспейса (`--workspace`, `--project`, `--fake`); bench.mjs - замеры собранного приложения (время до окна, память, терминал, поиск, «Расширения», панели, бандлы); parity.mjs - проигрыватель записанных сессий `test/parity/`; lib/driver.mjs - общий драйвер Electron, lib/coverage.mjs - покрытие `src/` для `npm run test:coverage`, lib/fake-engine.mjs - подставной движок распознавания для тестов и smoke
- `docs/guide/` - страницы сайта документации для пользователя (не корпус требований); собирает `site/`
- `site/` - сайт документации (Astro и Starlight): `cd site && npm ci && npm run build && npm run verify`; публикует `.github/workflows/docs-site.yml` в GitHub Pages
- `src/main/` - главный процесс Electron; точки входа main.ts и preload.ts, меню - menu.ts. Сессии в pty и хуки: sessions, claude-args, prelaunch (команда проекта перед запуском claude, `userData/session-prelaunch.json`; где подтверждена - `userData/prelaunch-approvals.json`), events-store, session-args, history; инструменты сессий и текст итога report_done: session-tools, report-text. Файлы и git: files, allowed-paths, open-path, git, git-search, search-run, search-args. Проекты и воркспейсы: projects, workspaces. Паспорт проекта (файлы, состояние в `.cyborg/passport/`, проба вкладкой и `report_passport`): passport. Трекеры: trackers, mrs, mrs-service, task-details, jira, jira-service. Кнопки: commands, command-store, prompts, prompt-store, suggestions. Действия фичи 22 (пункты дерева, консольные команды): action-layers (склейка и раскладка слоя, действующий набор двух мест, владение сочетанием и жестом), action-store (файлы слоя: `<воркспейс>.actions.json` рядом с файлом воркспейса и `userData/actions.json`), action-values (подстановки и причины недоступности), action-shell (шаблон оболочки, значения параметрами), action-tail (хвост вывода и итог), action-approvals (одобрения команд, `userData/action-approvals.json`), action-terminal (окно терминала), action-jobs (фоновые команды: «Идёт», «Остановить», итог), action-menu (меню строки дерева), action-run (запуск: отказы, окно согласия, режим), action-ipc (каналы действий окна, ссылки задачи и MR из начала сессии). Окно «Расширения»: extensions*, hubs. Вопрос по выделенному: side-questions (очередь вопросов к моду cyborg-ask, его маршруты `/side/*` - в mcp.ts). Telegram-бот (фича 23): `telegram/` (service - подключение и состояние, bot - опрос и допуск, sender - отправка с повтором, topics и room - темы вкладок и общая, notices - что и когда писать, inbox - текст и голосовые человека, asks и ask-text - вопросы и разрешения кнопками, general - общая тема сессии Cyborg, ownership - замок бота, handover - переход бота в другой воркспейс, token-store - токен в хранилище секретов), asks (ждущие хуки `PermissionRequest`), human-message (запись текста человека в сессию), draft (черновик терминала). Распознавание голосовых (фича 25): `speech/` (catalog - закреплённые загрузки, speech - установка в `userData/speech/`, очередь и подсказка, listen - скрытое окно без сети, где идёт распознавание; его страница - `src/renderer/voice.ts` и voice-engine). Сессия Cyborg (фича 24): `cyborg-session/` (launch - набор ключей и его проверка, tools - инструменты сессии, button-tools - инструменты кнопок и пунктов дерева, только в ходе из её окна и с карточкой, work и work-source - MR и задачи проекта и задания вкладкам по ним, actions - карточки, пределы и журнал, service - очередь и ходы, window - окно и каналы, store - `userData/cyborg-session/`), preload её окна - cyborg-preload. Рядом лежат модульные тесты `*.test.ts`
- `src/shared/` - код, общий для главного процесса и интерфейса: extensions.ts (окно «Расширения»), search-pattern.ts (запрос поиска), passport.ts (перечень способностей паспорта проекта, подсчёт пробелов), side-question.ts (текст вопроса форку и строки окна вопроса), actions.ts (запись действия, жесты, встроенные пункты дерева, маска имени), telegram.ts и cyborg.ts, cyborg-window.ts (что главный процесс показывает окнам «Telegram» и «Сессия Cyborg»)
- `src/renderer/` - интерфейс: проекты, полоса сессий, xterm, дерево, Monaco; точка входа app.ts и index.html. Панели задач, MR и «Статус»: tasks, mrs, panel, status; кнопки-команды: command-bar и редакторы command-editor, prompt-editor, config-editor; окно «Кнопки» buttons-dialog; действия строки дерева (клик, жест, меню, сочетание, встроенные пункты) tree-actions, уведомления фоновых команд action-jobs; окно поиска search-dialog; окно «Расширения» extensions-dialog; точка и окно паспорта проекта passport-dialog; выделение в терминале и отдельный Shift - shift-tap, окно вопроса по сессии side-dialog; окно «Telegram…» telegram-dialog; отдельное окно сессии Cyborg - cyborg.ts, cyborg.html, cyborg.css
- `plugins/` - встроенные плагины Claude Code для сессий Cyborg, по каталогу на плагин: `cyborg` (ядро: скилл `skills/parallel-sessions`, хук `hooks/lsp-reap.sh` - гасит LSP сессии в удалённом каталоге и после EnterWorktree/ExitWorktree, Claude Code поднимает его в текущем), `cyborg-ask` (мод `hooks/ask.ts` - долгим опросом `/side/next` сервера Cyborg забирает вопрос по выделенному, задаёт его `$.model.fork` на кэше сессии и шлёт ответ в `/side/answer`) и `cyborg-limits` (мод `hooks/limits-footer.tsx` - лимиты подписки в строке режима; контракт состояния `types/`, тест `tests/` - `claude plugin test plugins/cyborg-limits`); сборка кладёт их в `dist/plugins` без `tests/`, включённые в окне «Расширения» (`src/main/builtin-plugins.ts`, выбор в userData `builtin-plugins.json`) сессия получает ключами `--plugin-dir`
- `fixtures/` - подставные программы и данные для smoke, замеров и записанных сессий: fake-bin (claude, gh, jira, shell), slow-git (медленный `rev-parse --show-toplevel`), claude-home (каталог настроек Claude), market (магазин плагинов), voice.oga (запись для голосового)
- `test/` - тесты на node:test, по файлу на область (хранилища, меню, поиск, расширения, кнопки, действия `action-*` и `actions-*`, клавиатура интерфейса, статические проверки, запуск Electron драйвером стенда и выбор записей `scripts/parity.mjs`); запускает scripts/test.mjs; общие заготовки - helpers.ts и `*-rig.ts`; `test/parity/` - записанные сессии S1-S18 (JSON, играет scripts/parity.mjs); `test/baseline/` - сырые результаты замеров базы PL-09 (JSON и логи bench, measure, parity), см. README в каталоге
- `.github/` - workflows ci.yml (сборка, типы, тесты, smoke, корпус) и docs-site.yml (сайт), dependabot.yml

## Правила

Свода правил нет: ревью судит по практике стека; свод из истории ревью MR собирает `/dex-rulebook-miner:rulebook`.

## Запреты

- `dist/` - scripts/build.mjs:5 пересоздаёт каталог при каждой сборке; .gitignore:2
- `node_modules/` - node_modules/
- `package-lock.json` - package-lock.json
<!-- <<< dex-auto: flow -->
