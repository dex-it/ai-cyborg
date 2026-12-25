<p align="center">
  <img src="../assets/icon.svg" alt="Cyborg Harness" width="128" height="128">
</p>

<h1 align="center">Cyborg Harness: приложение Cyborg на ядре</h1>

<p align="center">
  <b>Рабочее место для параллельных сессий Claude Code, собранное из плагинов</b>
  <br />
  Окно, меню и раскладка поверх ядра; всё предметное приходит поставкой плагинов.
  <br />
  <br />
  <a href="https://github.com/dex-it/ai-cyborg/actions/workflows/harness-app.yml"><img src="https://github.com/dex-it/ai-cyborg/actions/workflows/harness-app.yml/badge.svg" alt="CI"></a>
  <img src="https://img.shields.io/badge/macOS%20%7C%20Linux-lightgrey" alt="macOS и Linux">
  <img src="https://img.shields.io/badge/Node.js-24.15%2B-339933" alt="Node.js 24.15+">
  <img src="https://img.shields.io/badge/статус-ранняя%20версия-orange" alt="Статус: ранняя версия">
  <br />
  <br />
  <a href="#зачем">Зачем</a>
  ·
  <a href="#возможности">Возможности</a>
  ·
  <a href="#быстрый-старт">Быстрый старт</a>
  ·
  <a href="#клавиши">Клавиши</a>
  ·
  <a href="#как-это-устроено">Как это устроено</a>
  ·
  <a href="https://dex-it.github.io/cyborg-plugins/">Документация</a>
  ·
  <a href="#разработка">Разработка</a>
</p>

## Зачем

Cyborg из корня репозитория - одно приложение, где всё предметное зашито внутрь. Здесь то же рабочее место собрано иначе: приложение в каталоге `harness-app/` даёт окно, меню и раскладку поверх ядра [Cyborg Harness](https://github.com/dex-it/cyborg-harness), а возможности приходят плагинами из [cyborg-plugins](https://github.com/dex-it/cyborg-plugins). Существующий Cyborg (`./cyborg` в корне репозитория) оно не меняет и не заменяет: свой `package.json`, свой каталог данных («Cyborg Harness»), свой воркспейс.

Задача и критерии приёмки - [cyborg-plugins#40](https://github.com/dex-it/cyborg-plugins/issues/40).

## Возможности

Их дают плагины поставки; подробности и ограничения - на странице каждого.

| | |
|---|---|
| [Сессии](https://dex-it.github.io/cyborg-plugins/catalog/sessions/sessions/) | несколько сессий Claude Code во вкладках, прошлые сессии проекта, дочерние сессии, вопрос по выделенному |
| [Удалённые сессии](https://dex-it.github.io/cyborg-plugins/catalog/sessions/remote-sessions/) | `claude` на хосте Linux по SSH, окно и дерево остаются у вас |
| [Изоляция и уведомления](https://dex-it.github.io/cyborg-plugins/catalog/sessions/session-isolation/) | свой worktree у параллельных сессий, [системное уведомление](https://dex-it.github.io/cyborg-plugins/catalog/sessions/session-notifications/), когда сессия ждёт |
| [Дерево файлов](https://dex-it.github.io/cyborg-plugins/catalog/code/files/) и [просмотр](https://dex-it.github.io/cyborg-plugins/catalog/code/viewer/) | статусы git, смена ветки, Monaco, Markdown, запуск скрипта |
| [Поиск](https://dex-it.github.io/cyborg-plugins/catalog/code/search/) | файл по имени и строка в файлах и изменениях |
| [Задачи, MR и «Статус»](https://dex-it.github.io/cyborg-plugins/catalog/trackers/trackers/) | GitHub, GitLab и Jira, сессия по задаче и ревью |
| [Кнопки](https://dex-it.github.io/cyborg-plugins/catalog/workbench/command-buttons/) и [следующие шаги](https://dex-it.github.io/cyborg-plugins/catalog/sessions/next-actions/) | свои фразы и команды, предложения модели под терминалом |
| [Расширения Claude Code](https://dex-it.github.io/cyborg-plugins/catalog/extensions/claude-extensions/) | магазины, плагины, скиллы, серверы MCP |
| [Окружение](https://dex-it.github.io/cyborg-plugins/catalog/workbench/managed-env/) | переменные и команда перед запуском Claude |
| [Паспорт проекта](https://dex-it.github.io/cyborg-plugins/catalog/code/project-passport/) | пробелы проекта и сессия на их исправление |
| [Проекты и воркспейсы](https://dex-it.github.io/cyborg-plugins/catalog/code/projects/) | проект из нескольких репозиториев, воркспейс - файл `.cyws` |

## Быстрый старт

Нужны Node 24 (не ниже 24.15: этого требует `node-gyp`, которым собирается `node-pty`), компилятор для `node-pty` и два клона: ядро и плагины. Пакеты ядра и бандлы плагинов ещё не опубликованы, поэтому берутся из клонов.

```sh
# ядро
cd ../cyborg-harness && npm ci --ignore-scripts && npm run build:packages
# плагины
cd ../cyborg-plugins && npm ci && npm run harness:link -- ../cyborg-harness
# приложение
cd ../ai-cyborg/harness-app
./cyborg
```

`./cyborg` проверяет `git`, Node 24 и `npm`, при первом запуске и после смены `package-lock.json` ставит зависимости, собирает приложение и открывает окно; аргументы передаются приложению, относительный `--workspace` считается от каталога вызова. Скрипт можно вызывать по ссылке из `PATH`. То же по шагам: `npm ci && npm start`.

| Переменная | Что задаёт | По умолчанию |
|---|---|---|
| `CYBORG_HARNESS_DIR` | клон ядра с собранными пакетами | `../../cyborg-harness` |
| `CYBORG_PLUGINS_DIR` | клон `cyborg-plugins`: поставка собирается из него | `../../cyborg-plugins` |
| `CYBORG_BUNDLE_DIR` | распакованный архив бандла из релиза (`bundle.json` и `delivery/`) вместо клона | нет |

Аргументы приложения: `--workspace=<файл>` или `--workspace <файл>`, `--no-workspace`, `--safe-mode`, `--user-plugins`, `--trace-args`. `--workspace` без пути и с каталогом - окно ошибки и выход.

### Упаковка и установка

```sh
npm run build && npm run pack   # на той платформе, под которую пакет
```

В `out/` появится `cyborg-harness-<версия>-<платформа>-<архитектура>` - `.zip` на macOS, `.tar.gz` на Linux; такие же пакеты прикладывает к прогону workflow `harness-app`. Поставка плагинов лежит внутри `app.asar`, `node-pty` - в `app.asar.unpacked`, фьюзы Electron выключают режим Node, `NODE_OPTIONS` и `--inspect`.

- macOS: распаковать и перенести `Cyborg Harness.app` в «Программы». Сборка подписана ad hoc, без Developer ID и нотаризации, поэтому Gatekeeper не даст открыть скачанный архив обычным способом: `xattr -dr com.apple.quarantine "/Applications/Cyborg Harness.app"`.
- Linux: распаковать и запустить `cyborg-harness`. Если система не даёт песочнице Chromium подняться (AppArmor в Ubuntu 23.10+), владельцем `chrome-sandbox` делается root с правами `4755`.

Запуск из Dock и Finder: у упакованного приложения `PATH` дополняется из оболочки входа, иначе `claude`, `git` и `gh` не найдутся.

Запуск из терминала сессии агента: метки родительской сессии (`CLAUDECODE`, `CLAUDE_CODE_SESSION_ID` и остальные из того же списка, что у приложения в корне) снимаются на старте, настройки Claude Code из окружения остаются.

## Клавиши

| Действие | Linux | macOS |
|---|---|---|
| Новая сессия | `Ctrl+Shift+N` | `Cmd+Shift+N` |
| Найти файл, в файлах, в изменениях | `Ctrl+P`, `Ctrl+Shift+F`, `Ctrl+Shift+D` | `Cmd+P`, `Cmd+Shift+F`, `Cmd+Shift+D` |
| Расширения Claude Code, «Окружение» | `Ctrl+Shift+X`, `Ctrl+Shift+E` | `Cmd+Shift+X`, `Cmd+Shift+E` |
| Следующая и предыдущая область окна | `F6`, `Shift+F6` | `F6`, `Shift+F6` |
| Вкладки: перейти и выбрать | стрелки, `Home`, `End`; `Enter` или пробел | так же |
| Размер шрифта терминала | `Ctrl+колесо`, сброс `Ctrl+0` | `Cmd+колесо`, сброс `Cmd+0` |
| Копировать и вставить в терминале | `Ctrl+Shift+C`, `Ctrl+Shift+V` | `Cmd+C`, `Cmd+V` |
| Выход | `Ctrl+Q` | `Cmd+Q` |

Остальные сочетания и переназначение - [страница клавиш](https://dex-it.github.io/cyborg-plugins/hotkeys/).

## Как это устроено

### Состав

`app.config.json` называет бандл:

```json
{ "bundle": "ai-cyborg" }
```

Это весь перенесённый Cyborg: проекты, сессии (локальные и по SSH), код и поиск, задачи и MR, паспорт проекта, кнопки-команды и следующие шаги, расширения Claude Code, управляемое окружение. Состав задаёт [`bundles/ai-cyborg.json`](https://github.com/dex-it/cyborg-plugins/blob/master/bundles/ai-cyborg.json). Выпуска бандлов ещё нет, поэтому бандл собирается из клона плагинов; CI собирает из него архив и берёт приложению распакованный архив (`CYBORG_BUNDLE_DIR`), как возьмёт его из выпуска.

Какие плагины включены, записано в `cyborg.json` каталога данных (`plugins.enabled`). Первый запуск включает всю поставку; плагин, появившийся в новой поставке, включается при следующем запуске, а убранный из списка человеком не возвращается.

### Окно и меню

| Область ядра | Где в окне |
|---|---|
| `sidebar` | слева: выбор проекта сверху, остальные виды вкладками («Дерево» открыто при запуске) |
| `main` | в центре: виды плагинов с документами - вкладками («Сессии», «Файлы»), остальные - полосами внизу |
| `toolbar` | верхняя строка |
| `popup` | выезжающая панель справа |
| `modal` | модальное окно слоя ядра |

Названия меню у ядра закрытым списком (`workspace`, `view`, `tools`, `window`), поэтому «Проект», «Поиск», «Расширения» и «Кнопки» приложение собирает по плагину пункта (`src/main/menu.ts`). Раздела без пунктов в меню нет. «Вид → Открыть каталог настроек» открывает каталог данных приложения (`cyborg.json`, «Недавние», журналы). Меню пересобирается и при фокусе окна: «Недавние» пополняют соседние процессы.

Первый запуск без единого воркспейса показывает окно «Новый воркспейс»: имя и файл `.cyws` (по умолчанию `~/<имя>.cyws`, «Папка…» меняет папку). Существующий файл не перезаписывается - окно предлагает открыть его; «Отмена» оставляет окно без воркспейса. То же окно открывают «Воркспейс → Создать…» и баннер; при открытом воркспейсе новый открывается отдельным окном. Открывший созданный воркспейс процесс предлагает первый проект формой плагина `projects`: выбор репозиториев в ней и даёт плагинам доступ к ним. Прежние `.json` этого приложения открываются вторым фильтром, выбор файла начинается с прошлой папки. «Недавние» пополняет только открывшийся воркспейс.

Файл воркспейса Cyborg из корня репозитория приложение не открывает и говорит почему: расширение у них общее, а формат и замок разные, и переноса данных нет ([решение 7](https://dex-it.github.io/cyborg-plugins/development/decisions/)). Запуск без аргументов такой файл пропускает.

Версия сборки - `мажор.минор.ДДММ-хеш` коммита, как у приложения в корне: её называют заголовок окна («<воркспейс> - <проект> - Cyborg Harness v.<версия>»), «О программе» и диагностика.

`alert`, `confirm` и `prompt` не используются: вопросы и сообщения плагинов показывает слой окна ядра, сообщения самого окна - `<dialog>`, вопросы о потере живых сессий - системный диалог главного процесса.

## Границы

- macOS и Linux; Windows не проверяется и не поддерживается.
- Файлы воркспейса и настройки Cyborg из корня репозитория не переносятся.
- Выпуска бандлов и пакетов ядра ещё нет: сборка идёт из клонов.

## Статус

Ранняя версия. Чего ещё нет:

- Перетаскивание из дерева в терминал в настоящем окне не проверено: путь отдаёт плагин `files`, ядро сверяет его с `fs.read` плагина, а `smoke` мышью не тащит.
- Подпись и нотаризация macOS, релиз по тегу, запуск из Dock и клик по уведомлению человеком.

## Документация

[Сайт плагинов](https://dex-it.github.io/cyborg-plugins/): [возможности](https://dex-it.github.io/cyborg-plugins/features/), [клавиши](https://dex-it.github.io/cyborg-plugins/hotkeys/), [решения по переносу](https://dex-it.github.io/cyborg-plugins/development/decisions/). Документация Cyborg из корня репозитория - [dex-it.github.io/ai-cyborg](https://dex-it.github.io/ai-cyborg/).

## Разработка

### Проверки

```sh
npm run typecheck && npm test   # меню, раскладка, включение плагинов, PATH, файлы и создание воркспейса, скрипт запуска, запрет alert/confirm
npm run smoke                   # настоящее окно после сборки; на Linux: xvfb-run -a node scripts/smoke.mjs --no-sandbox
npm run smoke:packed            # упакованное приложение после npm run pack
```

Дымовая проверка ждёт, что все плагины поставки активны, в журнале ядра нет отказов (`rejected`, `invalid`, `failed` и родственных им) и отказов CSP, каждый вид отрисован, пункты плагинов дошли до меню (в том числе разделы «Расширения» и «Кнопки»), а модальное окно плагина открывается и закрывается.
Ещё она проверяет, что стрелка по боковым вкладкам двигает только фокус, а файл вне зон броска отклонён. Второй запуск идёт с проектом и сессией подставного `claude` (`fixtures/fake-bin` в корне репозитория): размер шрифта терминала меняется колесом и сбрасывается, приложение выходит по SIGTERM без вопроса, и процесс сессии завершается.

Проверка упакованного приложения: фьюзы в бинарнике, плагины работают из `app.asar`, `node-pty` оттуда запускает процесс, подмена встроенного плагина из каталога пользователя отвергнута, изменённый файл поставки виден в окне (поставка проверяется в режиме `warn`: приложение предупреждает, но не отказывает).
