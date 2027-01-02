---
status: review
date: 2026-10-26
---

# Матрица верификации требований

Сформирована `npm run corpus:matrix` из полей `verification` SRS фич; руками не правится, CI проверяет, что она не устарела.
Уровень выводится из текста: `автотест` - названы файлы `*.test.ts`; `smoke` - назван `scripts/smoke.mjs`; `ручная` - замер у владельца
(`npm run measure`); `осмотр и демонстрация` - ничего из перечисленного. Уровни складываются: `автотест + smoke`.

Требований: 322; с автотестом - 251, из них со smoke - 59; только smoke - 11; ручная - 2; только осмотр и демонстрация - 58.

| Требование | Название | Фича | Уровень | Файлы |
|---|---|---|---|---|
| FR-1001 | Панель задач в рабочей области | 01-tasks-panel | smoke | `scripts/smoke.mjs` |
| NFR-1001 | Токен трекера не проходит через Cyborg | 01-tasks-panel | автотест | `test/trackers.test.ts` |
| FR-1002 | Источники задач по remote проекта | 01-tasks-panel | автотест | `test/trackers.test.ts`, `test/stores.test.ts` |
| NFR-1002 | Сеть только к трекерам, хабам магазинов, Telegram и загрузке распознавания | 01-tasks-panel | автотест | `test/trackers.test.ts`, `test/telegram.test.ts`, `test/speech.test.ts` |
| FR-1003 | Выборка открытых задач со всех страниц | 01-tasks-panel | автотест | `test/trackers.test.ts` |
| NFR-1003 | Пределы ожидания CLI трекера | 01-tasks-panel | автотест | `test/cli-limits.test.ts`, `test/mrs.test.ts`, `test/trackers.test.ts` |
| FR-1004 | Фильтр «Назначено мне» на стороне трекера | 01-tasks-panel | автотест | `test/trackers.test.ts` |
| NFR-1004 | Время загрузки панели задач | 01-tasks-panel | ручная | `scripts/measure.mjs` |
| FR-1005 | Сортировка | 01-tasks-panel | автотест | `test/model.test.ts` |
| FR-1006 | Снимок задач и его фоновое обновление | 01-tasks-panel | автотест | `test/flow.test.ts`, `test/tasks-view.test.ts` |
| FR-1007 | Отказ источника не скрывает остальные | 01-tasks-panel | автотест | `test/trackers.test.ts` |
| FR-1008 | Пустые состояния панели | 01-tasks-panel | автотест | `test/model.test.ts`, `test/tasks-view.test.ts` |
| FR-1009 | Раздел «Источники задач» диалога проекта | 01-tasks-panel | автотест | `test/model.test.ts`, `test/trackers.test.ts` |
| FR-1010 | Включение источников GitHub и GitLab | 01-tasks-panel | автотест | `test/stores.test.ts`, `test/trackers.test.ts` |
| FR-1011 | «Начать» в репозитории задачи | 01-tasks-panel | автотест | `test/flow.test.ts` |
| FR-1012 | Начальный промпт сессии задачи | 01-tasks-panel | автотест | `test/trackers.test.ts` |
| FR-1013 | Повторное «Начать» | 01-tasks-panel | автотест | `test/flow.test.ts` |
| FR-1014 | Заголовок сессии задачи | 01-tasks-panel | автотест | `test/model.test.ts`, `test/trackers.test.ts` |
| FR-1015 | Привязка задачи к сессии только в памяти | 01-tasks-panel | автотест | `test/static-guards.test.ts` |
| FR-1016 | Только чтение трекера и git | 01-tasks-panel | автотест | `test/trackers.test.ts`, `test/task-details.test.ts`, `test/mrs.test.ts` |
| FR-1017 | Проверка аргументов каналов главным процессом | 01-tasks-panel | автотест | `test/trackers.test.ts`, `test/mrs.test.ts`, `test/task-details.test.ts` |
| FR-1018 | Данные задачи - текстом | 01-tasks-panel | автотест | `test/static-guards.test.ts` |
| FR-1019 | Проверка входа в трекеры переиспользуется между выборками | 01-tasks-panel | автотест | `test/trackers.test.ts`, `test/flow.test.ts` |
| FR-1020 | Метки, автор и исполнители в запросе списка | 01-tasks-panel | автотест | `test/trackers.test.ts` |
| FR-1021 | Метки в строке задачи | 01-tasks-panel | автотест | `test/model.test.ts`, `test/tasks-view.test.ts` |
| FR-1022 | Фильтр по комбинации меток | 01-tasks-panel | автотест | `test/model.test.ts`, `test/tasks-view.test.ts` |
| FR-1023 | Детали задачи раскрытием строки | 01-tasks-panel | автотест | `test/model.test.ts`, `test/tasks-view.test.ts` |
| FR-1024 | Описание задачи только по задаче текущей выборки | 01-tasks-panel | автотест | `test/task-details.test.ts` |
| FR-1025 | Открытие задачи в системном браузере | 01-tasks-panel | автотест | `test/task-details.test.ts` |
| FR-1026 | Повреждённый файл воркспейса не теряется | 01-tasks-panel | автотест | `test/workspace-text.test.ts`, `test/workspaces.test.ts`, `test/stores.test.ts` |
| FR-1027 | Каналы файлов и git отвечают только по разрешённым каталогам | 01-tasks-panel | автотест | `test/allowed-paths.test.ts` |
| FR-1028 | Воркспейс - файл проектов и его выбор при запуске | 01-tasks-panel | автотест + smoke | `test/workspaces.test.ts`, `test/launcher.test.ts`, `scripts/smoke.mjs` |
| FR-1029 | Один воркспейс - один процесс, замок и «Недавние» | 01-tasks-panel | автотест + smoke | `test/workspaces.test.ts`, `test/menu.test.ts`, `scripts/smoke.mjs` |
| FR-1030 | Окно первого запуска создаёт воркспейс | 01-tasks-panel | автотест + smoke | `test/workspaces.test.ts`, `test/workspace-text.test.ts`, `scripts/smoke.mjs` |
| FR-1031 | Возврат из сессии к её строке на панели | 01-tasks-panel | автотест | `test/panel-return.test.ts`, `test/tasks-view.test.ts` |
| FR-1032 | Каналы ввода, размера и завершения сессии отбрасывают недопустимые аргументы | 01-tasks-panel | автотест | `test/session-args.test.ts`, `src/main/sessions.test.ts` |
| FR-1033 | Смена воркспейса в этом окне: «Воркспейс → Открыть…» | 01-tasks-panel | автотест | `test/workspaces.test.ts`, `test/menu.test.ts` |
| FR-2001 | Источники MR - источники задач | 02-mr-view | автотест | `test/mrs.test.ts` |
| NFR-2001 | Предел деталей MR и процессов CLI | 02-mr-view | автотест | `test/mrs.test.ts` |
| FR-2002 | Выборка открытых MR со всех страниц | 02-mr-view | автотест | `test/mrs.test.ts` |
| NFR-2002 | Время загрузки вида MR/PR | 02-mr-view | ручная | `scripts/measure.mjs` |
| FR-2003 | Пайплайн и апрувы MR | 02-mr-view | автотест | `test/mrs.test.ts` |
| FR-2004 | Отказ источника и не полученные поля | 02-mr-view | автотест | `test/mrs.test.ts` |
| FR-2005 | Фильтр MR | 02-mr-view | автотест | `test/mrs.test.ts` |
| FR-2006 | Строка MR | 02-mr-view | автотест | `test/mrs.test.ts`, `test/model.test.ts`, `test/flow.test.ts` |
| FR-2007 | Сортировка MR | 02-mr-view | автотест | `test/model.test.ts` |
| FR-2008 | Пустые состояния вида MR/PR | 02-mr-view | автотест | `test/model.test.ts` |
| FR-2009 | Обновление вида MR/PR | 02-mr-view | автотест | `test/flow.test.ts`, `test/mrs.test.ts` |
| FR-2010 | Действие по автору MR | 02-mr-view | автотест | `test/model.test.ts`, `test/mrs.test.ts` |
| FR-2011 | Сессия MR и её первое сообщение | 02-mr-view | автотест | `test/mrs.test.ts`, `test/flow.test.ts` |
| FR-2012 | Повторное действие по MR | 02-mr-view | автотест | `test/flow.test.ts` |
| FR-2013 | Заголовок сессии MR | 02-mr-view | автотест | `test/model.test.ts`, `test/mrs.test.ts` |
| FR-2014 | Привязка MR к сессии только в памяти | 02-mr-view | автотест | `test/static-guards.test.ts` |
| FR-2015 | Данные MR - текстом | 02-mr-view | автотест | `test/model.test.ts` |
| FR-2016 | Проверка аргументов каналов MR | 02-mr-view | автотест | `test/mrs.test.ts` |
| FR-3001 | Строка дерева - источник перетаскивания | 03-path-drop | автотест | `test/drop-path.test.ts` |
| FR-3002 | Бросок на терминал и вкладку «Claude» | 03-path-drop | автотест | `test/drop-path.test.ts` |
| FR-3003 | Кавычки и склейка путей | 03-path-drop | автотест | `test/drop-path.test.ts` |
| FR-3004 | Путь файла ОС | 03-path-drop | автотест | `test/drop-path.test.ts` |
| FR-3005 | Бросок вне зон | 03-path-drop | smoke | `scripts/smoke.mjs` |
| FR-4001 | Раскрытие каталога только по клику на него | 04-session-tree | автотест | `test/tree.test.ts` |
| NFR-4001 | Обновление дерева и git-статуса не стоит лишнего времени | 04-session-tree | автотест | `test/tree.test.ts`, `src/main/git-filters.test.ts`, `src/main/git.test.ts` |
| FR-4002 | Сворачивание корня | 04-session-tree | автотест | `test/tree.test.ts` |
| FR-4003 | Раскрытие изолировано по сессии | 04-session-tree | автотест | `test/tree.test.ts` |
| FR-4004 | Корни дерева сессии без повтора пути | 04-session-tree | автотест | `test/roots.test.ts`, `test/tree.test.ts` |
| FR-4005 | Подпись и подсказка корня после ухода рабочего каталога | 04-session-tree | автотест | `test/roots.test.ts` |
| FR-4006 | Дерево управляется с клавиатуры | 04-session-tree | автотест | `test/tree-keys.test.ts`, `test/tree.test.ts` |
| FR-4007 | Клик по дереву не теряется при совпадении с опросом git | 04-session-tree | автотест | `test/render-ticket.test.ts` |
| FR-4008 | Дерево следует за выбранной вкладкой | 04-session-tree | осмотр и демонстрация | - |
| FR-5001 | Запуск одной командой | 05-macos-support | автотест | `test/launcher.test.ts` |
| FR-5002 | Клавиши команд своей системы | 05-macos-support | автотест | `test/platform.test.ts` |
| FR-5003 | Чтение журнала событий независимо от момента взвода наблюдателя | 05-macos-support | автотест | `src/main/sessions.test.ts` |
| FR-5004 | Платформенные умолчания | 05-macos-support | осмотр и демонстрация | - |
| FR-5005 | Автоматическая проверка PR | 05-macos-support | автотест | `test/launcher.test.ts` |
| FR-5006 | Меню приложения и закрытие окна | 05-macos-support | автотест | `test/menu.test.ts`, `src/main/sessions.test.ts` |
| FR-5007 | Пути репозиториев проекта - физические | 05-macos-support | автотест | `test/stores.test.ts` |
| FR-5008 | История сессий видит сессии worktree | 05-macos-support | автотест | `test/history.test.ts` |
| FR-5009 | Проверка согласованности корпуса в CI | 05-macos-support | автотест | `test/check-corpus.test.ts` |
| FR-6001 | README | 06-docs-site | осмотр и демонстрация | - |
| FR-6002 | Сайт документации | 06-docs-site | осмотр и демонстрация | - |
| FR-6003 | Публикация на GitHub Pages | 06-docs-site | осмотр и демонстрация | - |
| FR-7001 | Список веток репозитория | 07-branch-switch | автотест | `test/git-branch.test.ts` |
| FR-7002 | Смена ветки `git switch` по имени из списка | 07-branch-switch | автотест | `test/git-branch.test.ts` |
| FR-7003 | Отказ при работающей сессии | 07-branch-switch | автотест | `src/main/sessions.test.ts` |
| FR-7004 | Отказ в репозитории с конфигом, исполняющим команды | 07-branch-switch | автотест | `test/git-branch.test.ts` |
| FR-7005 | Меню выбора репозитория и ветки управляется с клавиатуры | 07-branch-switch | автотест | `test/list-keys.test.ts` |
| FR-8001 | Список прошлых сессий проекта | 08-session-history | автотест | `test/history.test.ts` |
| FR-8002 | Продолжение прошлой сессии | 08-session-history | автотест | `test/history.test.ts` |
| FR-8003 | Удаление прошлой сессии | 08-session-history | автотест | `test/history.test.ts` |
| FR-8004 | Список прошлых сессий управляется с клавиатуры | 08-session-history | автотест | `test/list-keys.test.ts` |
| FR-8005 | Удаление нескольких прошлых сессий разом | 08-session-history | автотест + smoke | `test/selection.test.ts`, `scripts/smoke.mjs` |
| FR-9001 | Инструкция изоляции в каждой сессии | 09-session-isolation | автотест | `test/history.test.ts`, `test/trackers.test.ts`, `test/mrs.test.ts` |
| FR-9002 | Порядок аргументов запуска | 09-session-isolation | автотест | `test/history.test.ts`, `test/trackers.test.ts`, `test/mrs.test.ts` |
| FR-9003 | Решает модель, Cyborg передаёт и следит | 09-session-isolation | автотест | `src/main/sessions.test.ts` |
| FR-10001 | Размер шрифта окна | 10-ui-preferences | автотест + smoke | `test/font-size.test.ts`, `scripts/smoke.mjs` |
| FR-10002 | Фильтры и сортировка панелей переживают перезапуск | 10-ui-preferences | автотест | `test/prefs.test.ts`, `test/model.test.ts` |
| FR-10003 | `Shift+Enter` - перевод строки в запросе | 10-ui-preferences | осмотр и демонстрация | - |
| FR-10004 | Порядок репозиториев проекта | 10-ui-preferences | автотест | `test/reorder.test.ts`, `test/roots.test.ts` |
| FR-10005 | Версия приложения, воркспейс и проект в заголовке окна | 10-ui-preferences | автотест + smoke | `test/title.test.ts`, `test/workspaces.test.ts`, `test/app-version.test.ts`, `scripts/smoke.mjs` |
| FR-10006 | Уведомление, когда сессия ждёт человека | 10-ui-preferences | автотест + smoke | `src/main/sessions.test.ts`, `test/notify.test.ts`, `test/notify-args.test.ts`, `scripts/smoke.mjs`, `test/menu.test.ts` |
| FR-10007 | Системное меню «Воркспейс» вместо меню проекта на панели | 10-ui-preferences | автотест + smoke | `test/menu.test.ts`, `scripts/smoke.mjs` |
| FR-10008 | Вкладки управляются с клавиатуры | 10-ui-preferences | автотест | `test/tabs.test.ts` |
| FR-10009 | Активная вкладка сессии видна в полосе | 10-ui-preferences | осмотр и демонстрация | - |
| FR-10010 | Диалоги названы для программ чтения с экрана | 10-ui-preferences | автотест | `test/static-guards.test.ts` |
| FR-10011 | После закрытия вкладки выбирается соседняя | 10-ui-preferences | автотест | `test/neighbor.test.ts` |
| FR-10012 | Пути и ссылки в выводе сессии открываются по клику | 10-ui-preferences | автотест | `test/term-links.test.ts` |
| FR-10013 | Главный процесс проверяет путь и адрес, открываемые по клику | 10-ui-preferences | автотест | `test/term-links.test.ts` |
| FR-10014 | Разделы системного меню в порядке платформы, «Справка» и «О программе» | 10-ui-preferences | автотест | `test/menu.test.ts` |
| FR-10015 | Выбор шрифта консоли, дерева и сессий | 10-ui-preferences | автотест + smoke | `test/fonts.test.ts`, `scripts/smoke.mjs` |
| FR-10016 | Окно «Настройки» | 10-ui-preferences | автотест + smoke | `test/settings-dialog.test.ts`, `test/env-page.test.ts`, `test/menu.test.ts`, `scripts/smoke.mjs` |
| FR-11001 | Jira в свойствах проекта | 11-status-hub | автотест | `test/jira.test.ts` |
| FR-11002 | Кнопка «Статус» и карточка | 11-status-hub | smoke | `scripts/smoke.mjs` |
| FR-11003 | Сбор и обновление данных | 11-status-hub | smoke | `scripts/smoke.mjs` |
| FR-11004 | Индикатор и счётчик | 11-status-hub | автотест | `test/status-model.test.ts` |
| FR-11005 | Задачи Jira на мне: список и связь с MR | 11-status-hub | автотест + smoke | `test/jira.test.ts`, `test/status-model.test.ts`, `scripts/smoke.mjs` |
| FR-11006 | Детали задачи Jira и открытие в браузере | 11-status-hub | автотест + smoke | `test/jira.test.ts`, `scripts/smoke.mjs` |
| FR-11007 | Мои MR/PR и MR на моё ревью | 11-status-hub | автотест | `test/status-model.test.ts` |
| FR-11008 | Сессия по задаче Jira | 11-status-hub | автотест + smoke | `test/jira.test.ts`, `scripts/smoke.mjs` |
| FR-11009 | Сессия по упавшему пайплайну, доработке и ревью из карточки | 11-status-hub | автотест | `test/jira.test.ts`, `test/status-model.test.ts` |
| FR-11010 | Только чтение и безопасность аргументов | 11-status-hub | автотест | `test/jira.test.ts`, `test/static-guards.test.ts` |
| FR-11011 | Отказы `jira-cli` и защита учётной записи | 11-status-hub | автотест | `test/jira.test.ts` |
| FR-11012 | Выбор проектов Jira для проекта | 11-status-hub | автотест + smoke | `test/jira.test.ts`, `scripts/smoke.mjs` |
| FR-12001 | Полоса кнопок под терминалом сессии | 12-command-buttons | smoke | `scripts/smoke.mjs` |
| FR-12002 | Отправка текста кнопки | 12-command-buttons | smoke | `scripts/smoke.mjs` |
| FR-12003 | Подстановки `{branch}`, `{pr}`, `{task}` | 12-command-buttons | автотест + smoke | `test/commands.test.ts`, `test/command-values.test.ts`, `scripts/smoke.mjs` |
| FR-12004 | Сочетание клавиш кнопки | 12-command-buttons | автотест + smoke | `test/commands.test.ts`, `scripts/smoke.mjs` |
| FR-12005 | Набор кнопок: слои по полям и проверка файла | 12-command-buttons | автотест + smoke | `test/commands.test.ts`, `test/commands-store.test.ts`, `scripts/smoke.mjs` |
| FR-12006 | Окно «Кнопки» и подхват правок без перезапуска | 12-command-buttons | автотест + smoke | `test/buttons.test.ts`, `test/buttons-service.test.ts`, `test/commands-store.test.ts`, `test/menu.test.ts`, `scripts/smoke.mjs` |
| FR-12007 | Инструкция сессии и разбор предложений модели | 12-command-buttons | автотест | `test/suggestions.test.ts`, `src/main/sessions.test.ts`, `test/history.test.ts`, `test/trackers.test.ts`, `test/mrs.test.ts` |
| FR-12008 | Предложенные кнопки на полосе | 12-command-buttons | smoke | `scripts/smoke.mjs` |
| FR-12009 | Промпты и свои кнопки запуска сессий: общий файл `prompts.json` и сборка первого сообщения | 12-command-buttons | автотест + smoke | `test/prompts.test.ts`, `test/buttons-service.test.ts`, `test/mrs.test.ts`, `test/trackers.test.ts`, `test/jira.test.ts`, `test/ipc-error.test.ts`, `scripts/smoke.mjs` |
| FR-12010 | Промпты и свои кнопки запуска в окне «Кнопки» | 12-command-buttons | автотест + smoke | `test/buttons.test.ts`, `test/buttons-service.test.ts`, `scripts/smoke.mjs` |
| FR-12011 | Меню кнопки полосы и сохранение предложенной кнопки | 12-command-buttons | smoke | `scripts/smoke.mjs` |
| FR-12012 | Операции окна над кнопкой полосы: выключение, замена, сочетание, удаление, порядок | 12-command-buttons | автотест + smoke | `test/buttons.test.ts`, `scripts/smoke.mjs` |
| FR-12013 | Свои кнопки запуска на карточках и подсказки кнопок запуска | 12-command-buttons | автотест + smoke | `test/prompts.test.ts`, `test/buttons-service.test.ts`, `scripts/smoke.mjs` |
| FR-12014 | Уведомление о кнопке, записанной сессией Cyborg, отмена и пометка «новая» | 12-command-buttons | автотест + smoke | `test/buttons-service.test.ts`, `scripts/smoke.mjs` |
| FR-13001 | Окно поиска вызывается из меню и сочетанием, на экране его нет | 13-file-search | автотест + smoke | `test/menu.test.ts`, `scripts/smoke.mjs` |
| FR-13002 | Поиск файла по части имени | 13-file-search | автотест + smoke | `test/search-model.test.ts`, `scripts/smoke.mjs` |
| FR-13003 | Запрос: подстрока, регистр, целое слово, регулярное выражение | 13-file-search | автотест + smoke | `test/search-model.test.ts`, `test/git-search.test.ts`, `scripts/smoke.mjs` |
| FR-13004 | Окно поиска управляется с клавиатуры | 13-file-search | автотест + smoke | `test/search-model.test.ts`, `test/tabs.test.ts`, `test/static-guards.test.ts`, `scripts/smoke.mjs` |
| FR-13005 | Список файлов корня | 13-file-search | автотест | `test/file-list.test.ts`, `test/allowed-paths.test.ts` |
| FR-13006 | Поиск по содержимому файлов | 13-file-search | автотест + smoke | `test/git-search.test.ts`, `scripts/smoke.mjs` |
| FR-13007 | Поиск по изменениям | 13-file-search | автотест + smoke | `test/git-search.test.ts`, `scripts/smoke.mjs` |
| FR-13008 | Каналы поиска проверяют аргументы, отменяют устаревшее и ограничены | 13-file-search | автотест | `test/git-search.test.ts`, `test/allowed-paths.test.ts` |
| FR-13009 | Переход к найденной строке | 13-file-search | smoke | `scripts/smoke.mjs` |
| FR-14001 | Окно вызывается из меню «Расширения» и сочетанием, на экране его нет | 14-extensions | автотест + smoke | `test/menu.test.ts`, `scripts/smoke.mjs` |
| FR-14002 | Области «Сессия», «Проект», «Везде» и группы по месту записи | 14-extensions | автотест + smoke | `test/extensions-model.test.ts`, `scripts/smoke.mjs` |
| FR-14003 | Вкладка «Магазины»: магазины, плагины и их состав | 14-extensions | автотест + smoke | `test/extensions-model.test.ts`, `test/extensions.test.ts`, `test/extensions-read.test.ts`, `scripts/smoke.mjs` |
| FR-14004 | Вкладка «Установленные»: плагины, скиллы, команды и агенты по областям | 14-extensions | автотест + smoke | `test/extensions-model.test.ts`, `test/extensions.test.ts`, `scripts/smoke.mjs` |
| FR-14005 | Вкладка «MCP»: серверы по областям, без секретов | 14-extensions | автотест + smoke | `test/extensions-read.test.ts`, `test/extensions.test.ts`, `test/extensions-model.test.ts`, `scripts/smoke.mjs` |
| FR-14006 | Проверка связи серверов MCP - только по кнопке | 14-extensions | автотест + smoke | `test/extensions.test.ts`, `test/extensions-model.test.ts`, `scripts/smoke.mjs` |
| FR-14007 | Фильтр по имени и описанию: подстрока и регулярное выражение | 14-extensions | автотест + smoke | `test/extensions-model.test.ts`, `scripts/smoke.mjs` |
| FR-14008 | Окно управляется с клавиатуры и читается программами экрана | 14-extensions | автотест + smoke | `test/tabs.test.ts`, `test/tree-keys.test.ts`, `test/static-guards.test.ts`, `scripts/smoke.mjs` |
| FR-14009 | Установка и удаление плагина | 14-extensions | автотест + smoke | `test/extensions-act.test.ts`, `test/extensions-model.test.ts`, `scripts/smoke.mjs` |
| FR-14010 | Подключение и отключение магазина | 14-extensions | автотест + smoke | `test/extensions-act.test.ts`, `test/extensions-model.test.ts`, `scripts/smoke.mjs` |
| FR-14011 | Хабы: список, встроенные хабы, добавление, отключение, удаление | 14-extensions | автотест + smoke | `test/hubs.test.ts`, `test/extensions-model.test.ts`, `scripts/smoke.mjs` |
| FR-14012 | Поиск магазина в хабах и подключение из хаба | 14-extensions | автотест + smoke | `test/hubs.test.ts`, `test/extensions-model.test.ts`, `scripts/smoke.mjs` |
| FR-14013 | Чтение настроек Claude Code: источники, пределы, отсутствие claude | 14-extensions | автотест + smoke | `test/extensions.test.ts`, `test/extensions-read.test.ts`, `scripts/smoke.mjs` |
| FR-14014 | Каналы расширений проверяют аргументы и пути, действие одно за раз | 14-extensions | автотест | `test/extensions-act.test.ts` |
| FR-14015 | Статистика вызовов по журналам сессий | 14-extensions | автотест | `test/extensions-usage.test.ts`, `test/static-guards.test.ts` |
| FR-14016 | Переход на страницу магазина | 14-extensions | автотест | `test/extensions-usage.test.ts`, `test/extensions-model.test.ts` |
| FR-14017 | Размер окна меняется ручкой в углу и помнится | 14-extensions | автотест | `test/static-guards.test.ts` |
| FR-15001 | Сессия, запущенная Cyborg, подключена к его MCP-серверу своим конфигом | 15-session-mcp | автотест | `src/main/sessions.test.ts`, `test/mcp.test.ts`, `test/static-guards.test.ts` |
| NFR-15001 | Сервер принимает вызовы только от сессий Cyborg по их токену | 15-session-mcp | автотест | `test/mcp.test.ts`, `src/main/sessions.test.ts` |
| FR-15002 | Протокол: JSON-RPC в POST /mcp без потока SSE | 15-session-mcp | автотест | `test/mcp.test.ts` |
| FR-15003 | Передача вкладки интерфейсу по одноразовому ключу | 15-session-mcp | автотест | `test/session-tools.test.ts` |
| FR-15004 | open_session открывает вкладку в том же проекте с заданием первым сообщением | 15-session-mcp | автотест | `test/session-tools.test.ts`, `src/main/sessions.test.ts`, `test/mcp.test.ts` |
| FR-15005 | Состояние сессии для инструментов - по событиям хуков | 15-session-mcp | автотест | `src/main/sessions.test.ts` |
| FR-15006 | list_sessions перечисляет вкладки проекта с состоянием и хвостом ответа | 15-session-mcp | автотест | `test/session-tools.test.ts`, `src/main/sessions.test.ts` |
| FR-15007 | send_to_session пишет вставкой и Enter, когда запись не попадёт в чужой диалог | 15-session-mcp | автотест | `test/session-tools.test.ts`, `src/main/sessions.test.ts` |
| FR-15008 | Очередь сообщений работающей вкладке | 15-session-mcp | автотест | `src/main/sessions.test.ts` |
| FR-15009 | close_session закрывает вкладку проекта, не обрывая без force работу и вопрос соседки | 15-session-mcp | автотест | `test/session-tools.test.ts`, `src/main/sessions.test.ts`, `test/remote-tools.test.ts`, `test/mcp.test.ts` |
| FR-15010 | report_done у локальной сессии, открытой другой сессией, отдаёт итог открывшей | 15-session-mcp | автотест | `src/main/sessions.test.ts`, `test/notify.test.ts`, `test/session-tools.test.ts`, `test/remote-tools.test.ts` |
| FR-15011 | Выход дочерней локальной сессии сообщается открывшей, вкладка вышедшей остаётся видна инструментам | 15-session-mcp | автотест | `src/main/sessions.test.ts`, `test/session-tools.test.ts` |
| FR-15012 | Инструменты кнопок: list_buttons, add_button, update_button, disable_button | 15-session-mcp | автотест + smoke | `test/buttons-service.test.ts`, `test/buttons.test.ts`, `test/remote-tools.test.ts`, `test/session-tools.test.ts`, `test/cyborg-controls.test.ts`, `scripts/smoke.mjs` |
| FR-16001 | Markdown-файл открывается отрендеренным документом | 16-markdown-view | автотест + smoke | `test/md-links.test.ts`, `scripts/smoke.mjs` |
| NFR-16001 | Документ из репозитория не исполняет кода, не грузит сеть и не меняет окно | 16-markdown-view | автотест + smoke | `scripts/smoke.mjs`, `test/md-links.test.ts` |
| FR-16002 | Ссылки и картинки документа | 16-markdown-view | автотест + smoke | `test/md-links.test.ts`, `scripts/smoke.mjs` |
| FR-16003 | Правка исходника по кнопке и сохранение | 16-markdown-view | smoke | `scripts/smoke.mjs` |
| FR-16004 | Канал fs:write перезаписывает только существующий Markdown внутри разрешённых каталогов | 16-markdown-view | автотест | `test/allowed-paths.test.ts`, `test/write-file.test.ts`, `test/static-guards.test.ts` |
| FR-16005 | Файл изменён на диске после начала правки - вопрос, без согласия не перезаписан | 16-markdown-view | автотест + smoke | `scripts/smoke.mjs`, `test/write-file.test.ts` |
| FR-16006 | Несохранённая правка не теряется молча | 16-markdown-view | smoke | `scripts/smoke.mjs` |
| FR-17001 | Хосты проекта и меню запуска на хосте | 17-ssh-remote-agents | автотест | `test/remote-args.test.ts` |
| NFR-17001 | Хост и его данные защищены: токены в памяти и окружении, mcp.json 0600, чтение клонов в границе, без оболочки и без пароля | 17-ssh-remote-agents | автотест | `test/remote-args.test.ts`, `test/agentd.test.ts`, `test/remote-tools.test.ts`, `src/main/sessions.test.ts`, `test/remote-link.test.ts`, `test/remote-config.test.ts`, `test/remote-auth.test.ts`, `test/static-guards.test.ts` |
| FR-17002 | Проверка хоста и установка агента | 17-ssh-remote-agents | автотест | `test/remote-args.test.ts`, `test/remote-link.test.ts`, `test/remote-tools.test.ts` |
| NFR-17002 | Совместимость хоста и версий агента | 17-ssh-remote-agents | автотест | `test/remote-tools.test.ts`, `test/remote-link.test.ts`, `test/agentd.test.ts` |
| FR-17003 | Запуск: клоны репозиториев проекта, ветка, claude в script | 17-ssh-remote-agents | автотест | `test/agentd.test.ts`, `test/remote-link.test.ts`, `test/remote-tools.test.ts` |
| FR-17004 | Терминал, ввод, хуки и уведомления удалённой сессии | 17-ssh-remote-agents | автотест | `test/agentd.test.ts`, `test/remote-link.test.ts` |
| FR-17005 | Обрыв связи, переподключение, выход Cyborg и подхват | 17-ssh-remote-agents | автотест | `test/agentd.test.ts`, `test/remote-link.test.ts`, `test/remote-args.test.ts`, `test/notify-args.test.ts`, `test/static-guards.test.ts` |
| FR-17006 | Дерево, статус, ветка, просмотр и поиск файлов клонов без правки | 17-ssh-remote-agents | автотест | `test/agentd.test.ts`, `test/remote-link.test.ts`, `test/remote-args.test.ts`, `test/static-guards.test.ts` |
| FR-17007 | MCP-сервер Cyborg виден удалённой сессии обратным туннелем под токеном | 17-ssh-remote-agents | автотест | `test/agentd.test.ts`, `test/remote-tools.test.ts`, `test/remote-link.test.ts` |
| FR-17008 | spawn_agent порождает на хосте агента с заданием | 17-ssh-remote-agents | автотест | `test/remote-tools.test.ts`, `test/remote-link.test.ts` |
| FR-17009 | report_done фиксирует итог круга работы явным вызовом и сессию не закрывает | 17-ssh-remote-agents | автотест | `test/remote-tools.test.ts`, `test/agentd.test.ts`, `test/remote-link.test.ts` |
| FR-17010 | close_agent и закрытие вкладки убирают клоны, не теряя работу | 17-ssh-remote-agents | автотест | `test/agentd.test.ts`, `test/remote-tools.test.ts`, `test/remote-link.test.ts` |
| FR-17011 | Лимиты хоста | 17-ssh-remote-agents | автотест | `test/agentd.test.ts`, `test/remote-link.test.ts` |
| FR-17012 | Крестик вкладки и закрытие окна для удалённой сессии | 17-ssh-remote-agents | автотест | `test/remote-link.test.ts` |
| FR-17013 | Локальные сессии и соседство не меняются | 17-ssh-remote-agents | автотест | `test/remote-tools.test.ts`, `src/main/sessions.test.ts` |
| FR-17014 | Сон, пробуждение из «Истории» и перезапуск демона | 17-ssh-remote-agents | автотест | `test/agentd.test.ts`, `test/remote-link.test.ts` |
| FR-17015 | Место на хосте | 17-ssh-remote-agents | автотест | `test/agentd.test.ts`, `test/remote-link.test.ts`, `test/host-disk.test.ts`, `test/settings-dialog.test.ts` |
| FR-17016 | Доступы git и Claude у агента на хосте | 17-ssh-remote-agents | автотест | `test/remote-auth.test.ts`, `test/agentd.test.ts`, `test/remote-link.test.ts`, `test/remote-args.test.ts`, `test/settings-dialog.test.ts` |
| FR-17017 | Зеркало настройки Claude, доверие к клонам, память и MCP пользователя | 17-ssh-remote-agents | автотест | `test/remote-config.test.ts`, `test/agentd.test.ts`, `test/remote-link.test.ts` |
| FR-18001 | Кнопка «▶ Запустить в терминале» в шапке просмотра запускаемого файла | 18-run-file | автотест | `test/run-file.test.ts` |
| NFR-18001 | Имя файла, его каталог и shebang не исполняются как текст команды | 18-run-file | автотест | `test/run-file.test.ts` |
| FR-18002 | Запускаемый файл и команда его запуска: бит исполнения, shebang, расширение | 18-run-file | автотест | `test/run-file.test.ts` |
| FR-18003 | Предупреждение перед запуском неодобренного файла | 18-run-file | автотест | `test/run-file.test.ts` |
| FR-18004 | Одобрение относится к содержимому и команде и сверяется перед запуском | 18-run-file | автотест | `test/run-file.test.ts` |
| FR-18005 | Хранилище одобрений run-approvals.json | 18-run-file | автотест | `test/run-file.test.ts`, `test/static-guards.test.ts` |
| FR-18006 | Окно системного терминала: эмулятор на Linux, Terminal.app на macOS | 18-run-file | автотест | `test/run-file.test.ts` |
| FR-18007 | В окне терминала: каталог файла, окружение логин-оболочки без маркеров сессии, код выхода | 18-run-file | автотест | `test/run-file.test.ts` |
| FR-18008 | Запуск невозможен - окно «Файл не запущен» с причиной, до предупреждения | 18-run-file | автотест | `test/run-file.test.ts` |
| FR-18009 | Каналы file:runnable и file:run принимают только путь и решают всё в главном процессе | 18-run-file | автотест | `test/run-file.test.ts` |
| FR-19001 | Инструмент show_visualization принимает HTML и заголовок, показывает и возвращает номер | 19-visualization-panel | осмотр и демонстрация | - |
| NFR-19001 | Содержимое визуализации выполняется полностью изолированно | 19-visualization-panel | осмотр и демонстрация | - |
| FR-19002 | Панель визуализаций показывает визуализации активной сессии | 19-visualization-panel | осмотр и демонстрация | - |
| NFR-19002 | Тяжёлое или упавшее содержимое не подвешивает Cyborg | 19-visualization-panel | осмотр и демонстрация | - |
| FR-19003 | Содержимое - статические HTML, CSS и SVG, ссылки открывает браузер | 19-visualization-panel | осмотр и демонстрация | - |
| FR-19004 | Цвета темы Cyborg доступны содержимому переменными CSS | 19-visualization-panel | осмотр и демонстрация | - |
| FR-19005 | Копирование визуализации в буфер картинкой | 19-visualization-panel | осмотр и демонстрация | - |
| FR-19006 | Сохранение пары файлов PNG и HTML в каталог проекта | 19-visualization-panel | осмотр и демонстрация | - |
| FR-19007 | PNG снимается целиком на светлой теме в двойном разрешении | 19-visualization-panel | осмотр и демонстрация | - |
| FR-19008 | Инструкция сессии: когда показывать визуализацию | 19-visualization-panel | осмотр и демонстрация | - |
| FR-19009 | Удалённой сессии инструменты визуализаций не даются | 19-visualization-panel | осмотр и демонстрация | - |
| FR-19010 | Инструмент save_visualization сохраняет показанную визуализацию в текущий worktree или репозиторий сессии | 19-visualization-panel | осмотр и демонстрация | - |
| FR-20001 | Способности паспорта и файлы | 20-project-passport | осмотр и демонстрация | - |
| NFR-20001 | Проверка файлов не блокирует интерфейс | 20-project-passport | осмотр и демонстрация | - |
| FR-20002 | Пробел по файлам и метки «⚠» и «≈» | 20-project-passport | осмотр и демонстрация | - |
| NFR-20002 | Содержимое из репозитория и ответ пробы не исполняют кода и не грузят сеть | 20-project-passport | осмотр и демонстрация | - |
| FR-20003 | Проверка файлов паспорта без нажатия | 20-project-passport | осмотр и демонстрация | - |
| FR-20004 | Точка в строке проекта | 20-project-passport | осмотр и демонстрация | - |
| FR-20005 | Окно «Паспорт проекта» | 20-project-passport | осмотр и демонстрация | - |
| FR-20006 | Проба агента по кнопке | 20-project-passport | осмотр и демонстрация | - |
| FR-20007 | Проверка источника и подтверждение смысловых способностей | 20-project-passport | осмотр и демонстрация | - |
| FR-20008 | Отказ «Не нужно» | 20-project-passport | осмотр и демонстрация | - |
| FR-20009 | Проект из нескольких репозиториев и главный репозиторий | 20-project-passport | осмотр и демонстрация | - |
| FR-20010 | Исправление пробела сессией и повторная проба | 20-project-passport | осмотр и демонстрация | - |
| FR-20011 | Поручение сессии настройки начальным промптом | 20-project-passport | осмотр и демонстрация | - |
| FR-20012 | Кандидаты в скиллы и установка по решению человека | 20-project-passport | осмотр и демонстрация | - |
| FR-20013 | Без claude: проба и исправление недоступны, проверка файлов идёт | 20-project-passport | осмотр и демонстрация | - |
| FR-21001 | Переменная - имя и список кандидатов явного вида | 21-managed-env | автотест | `test/env-vars.test.ts`, `test/managed-env.test.ts`, `test/static-guards.test.ts` |
| NFR-21001 | Пределы переменных, кандидатов, выражений и файла | 21-managed-env | автотест | `test/env-vars.test.ts`, `test/env-eval.test.ts`, `test/managed-env.test.ts` |
| FR-21002 | Три состояния переменной и действия «Выбрать», «Снять», «Не трогать», «Удалить переменную» | 21-managed-env | автотест | `test/managed-env.test.ts`, `test/child-env.test.ts` |
| NFR-21002 | Значения переменных: классификация и доступ | 21-managed-env | автотест + smoke | `test/managed-env.test.ts`, `test/run-file.test.ts`, `test/agentd.test.ts`, `test/static-guards.test.ts`, `scripts/smoke.mjs` |
| FR-21003 | Одна сборка окружения и порядок слоёв | 21-managed-env | автотест | `test/child-env.test.ts`, `test/static-guards.test.ts`, `src/main/sessions.test.ts` |
| FR-21004 | Процессы, которые получают управляемое окружение, и ожидание готовности | 21-managed-env | автотест + smoke | `test/env-spawn.test.ts`, `test/child-env.test.ts`, `test/session-resume.test.ts`, `scripts/smoke.mjs` |
| FR-21005 | Терминал «Запустить» получает окружение файлом, значения не попадают в аргументы | 21-managed-env | автотест | `test/run-file.test.ts` |
| FR-21006 | Открытие адреса и файла системной программой с управляемым окружением | 21-managed-env | автотест | `test/env-spawn.test.ts` |
| FR-21007 | Сессии на хостах SSH получают переменные при запуске и пробуждении, значения - только в памяти демона | 21-managed-env | автотест | `test/agentd.test.ts`, `test/remote-link.test.ts` |
| FR-21008 | Токен входа Claude на хостах: «Вход Claude», без него - токен локальных процессов | 21-managed-env | автотест | `test/remote-link.test.ts` |
| FR-21009 | Вычисление выражения: момент, окружение запуска и значение | 21-managed-env | автотест | `test/env-eval.test.ts`, `test/managed-env.test.ts` |
| FR-21010 | Неудача, таймаут и отмена вычисления | 21-managed-env | автотест | `test/env-eval.test.ts`, `test/managed-env.test.ts`, `test/env-expr-secret-leak.test.ts` |
| FR-21011 | Последнее действие над переменной побеждает | 21-managed-env | автотест | `test/managed-env.test.ts` |
| FR-21012 | Хранение выбора и стартовое вычисление | 21-managed-env | автотест + smoke | `test/managed-env.test.ts`, `test/static-guards.test.ts`, `scripts/smoke.mjs` |
| FR-21013 | Правка определений в окне | 21-managed-env | автотест | `test/managed-env.test.ts` |
| FR-21014 | Раздел «Окружение» настроек, сочетание клавиш и пункт меню | 21-managed-env | автотест + smoke | `test/env-vars.test.ts`, `test/managed-env.test.ts`, `test/env-page.test.ts`, `test/menu.test.ts`, `scripts/smoke.mjs` |
| FR-21015 | Показ вычисленного значения | 21-managed-env | автотест + smoke | `test/managed-env.test.ts`, `test/env-vars.test.ts`, `test/env-page.test.ts`, `scripts/smoke.mjs` |
| FR-21016 | Пометка устаревших сессий и перезапуск | 21-managed-env | автотест + smoke | `test/managed-env.test.ts`, `src/main/sessions.test.ts`, `test/session-resume.test.ts`, `test/remote-link.test.ts`, `test/agentd.test.ts`, `test/static-guards.test.ts`, `scripts/smoke.mjs` |
| FR-21017 | Пометки, где значение переменной не действует | 21-managed-env | автотест | `test/managed-env.test.ts`, `test/static-guards.test.ts` |
| FR-21018 | Команда проекта перед запуском Claude | 21-managed-env | автотест + smoke | `test/prelaunch.test.ts`, `test/session-resume.test.ts`, `src/main/sessions.test.ts`, `test/env-page.test.ts`, `scripts/smoke.mjs` |
| FR-22001 | Запись действия: вид, режим, место, применимость, маска, жест | 22-actions | осмотр и демонстрация | - |
| NFR-22001 | Значения подстановок не исполняются оболочкой | 22-actions | осмотр и демонстрация | - |
| FR-22002 | Слои мест и предел 30 записей на место | 22-actions | осмотр и демонстрация | - |
| NFR-22002 | Модель авторизации консольной команды | 22-actions | осмотр и демонстрация | - |
| FR-22003 | Встроенные действия дерева | 22-actions | осмотр и демонстрация | - |
| NFR-22003 | Фоновая команда не блокирует интерфейс; пределы | 22-actions | осмотр и демонстрация | - |
| FR-22004 | Применимость пункта дерева и маска имени | 22-actions | осмотр и демонстрация | - |
| FR-22005 | Меню строки дерева | 22-actions | осмотр и демонстрация | - |
| FR-22006 | Жесты мыши на строке дерева | 22-actions | осмотр и демонстрация | - |
| FR-22007 | Сочетания клавиш строки дерева | 22-actions | осмотр и демонстрация | - |
| FR-22008 | Подстановки дерева | 22-actions | осмотр и демонстрация | - |
| FR-22009 | Текст агенту из дерева сессии | 22-actions | осмотр и демонстрация | - |
| FR-22010 | Текст агенту из дерева проекта без сессии | 22-actions | осмотр и демонстрация | - |
| FR-22011 | Консольная команда: оболочка, окружение, рабочий каталог | 22-actions | осмотр и демонстрация | - |
| FR-22012 | Режим терминала | 22-actions | осмотр и демонстрация | - |
| FR-22013 | Режим фона: «Идёт», «Остановить», итог | 22-actions | осмотр и демонстрация | - |
| FR-22014 | Отказы консольной команды до вопроса об одобрении | 22-actions | осмотр и демонстрация | - |
| FR-22015 | Согласие при первом запуске и повторная сверка | 22-actions | осмотр и демонстрация | - |
| FR-22016 | Хранилище одобрений команд | 22-actions | осмотр и демонстрация | - |
| FR-22017 | Одобрение сохранением слоя в окне «Кнопки» | 22-actions | осмотр и демонстрация | - |
| FR-22018 | Окно «Кнопки»: место «Дерево» и поля действия | 22-actions | осмотр и демонстрация | - |
| FR-22019 | Инструменты сессии Cyborg для действий | 22-actions | осмотр и демонстрация | - |
| FR-22020 | Предложения модели остаются текстом агенту | 22-actions | осмотр и демонстрация | - |
| FR-22021 | Прежние файлы кнопок и откат на прежнюю версию | 22-actions | осмотр и демонстрация | - |
| FR-23001 | Раздел «Telegram» настроек подключает своего бота и показывает его состояние | 23-telegram-bot | автотест | `test/telegram.test.ts` |
| NFR-23001 | Бот исполняет сообщения только привязанного человека | 23-telegram-bot | автотест | `test/telegram.test.ts` |
| FR-23002 | Бот привязывается к одному человеку одноразовым кодом из окна | 23-telegram-bot | автотест | `test/telegram.test.ts` |
| NFR-23002 | Токен бота лежит только в системном хранилище секретов | 23-telegram-bot | автотест | `test/telegram.test.ts` |
| FR-23003 | Бота держит один экземпляр Cyborg | 23-telegram-bot | автотест | `test/telegram.test.ts` |
| NFR-23003 | В Telegram уходит только названное в окне | 23-telegram-bot | автотест | `test/telegram-room.test.ts`, `test/telegram.test.ts` |
| FR-23004 | У каждой вкладки сессии своя тема в чате | 23-telegram-bot | автотест | `test/telegram-room.test.ts` |
| NFR-23004 | Сбой Telegram не мешает сессиям, сообщения не теряются молча | 23-telegram-bot | автотест | `test/telegram.test.ts` |
| FR-23005 | Бот сообщает о сессии, которая закончила ход или ждёт человека | 23-telegram-bot | автотест | `test/telegram-room.test.ts`, `src/main/sessions.test.ts` |
| FR-23006 | Текст человека в теме уходит в сессию этой темы | 23-telegram-bot | автотест | `test/telegram-room.test.ts`, `src/main/sessions.test.ts`, `test/draft.test.ts` |
| FR-23007 | На вопрос сессии с вариантами отвечают кнопками | 23-telegram-bot | автотест | `test/telegram-asks.test.ts`, `test/asks.test.ts` |
| FR-23008 | Запрос разрешения решают кнопками «Разрешить» и «Отклонить» | 23-telegram-bot | автотест | `test/telegram-asks.test.ts`, `test/asks.test.ts` |
| FR-23009 | Длинный текст приходит целиком | 23-telegram-bot | автотест | `test/telegram-text.test.ts` |
| FR-23010 | Общая тема показывает сессии и ведёт разговор с сессией Cyborg | 23-telegram-bot | автотест | `test/telegram-room.test.ts` |
| FR-23011 | Запоздавшее сообщение и устаревшая кнопка сами не исполняются | 23-telegram-bot | автотест | `test/telegram-room.test.ts`, `test/telegram-asks.test.ts` |
| FR-23012 | Человек переводит бота в нужный воркспейс из Telegram | 23-telegram-bot | автотест | `test/telegram-workspaces.test.ts`, `test/cyborg-service.test.ts` |
| FR-24001 | Сессия Cyborg одна на экземпляр, включена по умолчанию, модель выбирается | 24-cyborg-session | автотест | `test/cyborg-service.test.ts`, `test/cyborg-launch.test.ts` |
| NFR-24001 | У сессии Cyborg есть только инструменты управления | 24-cyborg-session | автотест | `test/cyborg-launch.test.ts`, `test/cyborg-service.test.ts` |
| FR-24002 | Сессия Cyborg видит проекты воркспейса и все вкладки | 24-cyborg-session | автотест | `test/cyborg-service.test.ts` |
| NFR-24002 | Сессия Cyborg подчиняется только человеку, сама действует в пределах | 24-cyborg-session | автотест | `test/cyborg-service.test.ts` |
| FR-24003 | Сессия Cyborg открывает вкладку с заданием в названном проекте | 24-cyborg-session | автотест | `test/cyborg-service.test.ts` |
| FR-24004 | Сессия Cyborg пишет вкладке любого проекта | 24-cyborg-session | автотест | `test/cyborg-service.test.ts` |
| FR-24005 | Работающую или ждущую ответа вкладку сессия Cyborg закрывает только с подтверждения человека | 24-cyborg-session | автотест | `test/cyborg-service.test.ts`, `test/telegram-general.test.ts` |
| FR-24006 | О каждом действии человеку сообщает сам Cyborg | 24-cyborg-session | автотест | `test/cyborg-service.test.ts`, `test/telegram-general.test.ts` |
| FR-24007 | Общая тема бота - разговор с сессией Cyborg | 24-cyborg-session | автотест | `test/telegram-general.test.ts`, `test/cyborg-service.test.ts` |
| FR-24008 | Сессия Cyborg открывается отдельным окном с терминалом | 24-cyborg-session | автотест + smoke | `scripts/smoke.mjs`, `test/cyborg-launch.test.ts` |
| FR-24009 | Сессия Cyborg запускается по нужде и продолжает разговор | 24-cyborg-session | автотест | `test/cyborg-service.test.ts` |
| FR-24010 | Обычные сессии прав сессии Cyborg не получают | 24-cyborg-session | автотест | `test/cyborg-service.test.ts`, `test/session-tools.test.ts`, `test/cyborg-launch.test.ts` |
| FR-24011 | Сессия Cyborg ждёт названную человеком вкладку | 24-cyborg-session | автотест | `test/cyborg-service.test.ts` |
| FR-24012 | Сессия Cyborg помнит проект, с которым работает человек | 24-cyborg-session | автотест + smoke | `test/cyborg-work.test.ts`, `scripts/smoke.mjs` |
| FR-24013 | Сессия Cyborg показывает MR и задачи проекта, не меняя их | 24-cyborg-session | автотест | `test/cyborg-work.test.ts` |
| FR-24014 | Сессия Cyborg берёт названные человеком MR и задачи в работу | 24-cyborg-session | автотест + smoke | `test/cyborg-work.test.ts`, `scripts/smoke.mjs` |
| FR-24015 | Кнопки и действия правит только сессия Cyborg, по слову из её окна | 24-cyborg-session | автотест + smoke | `test/cyborg-controls.test.ts`, `test/session-tools.test.ts`, `test/remote-tools.test.ts`, `test/cyborg-launch.test.ts`, `scripts/smoke.mjs` |
| FR-25001 | Голосовое сообщение становится текстом и уходит адресату темы | 25-telegram-voice | автотест | `test/telegram-voice.test.ts`, `test/speech.test.ts` |
| NFR-25001 | Звук не покидает компьютер | 25-telegram-voice | автотест | `test/speech.test.ts` |
| FR-25002 | Порядок темы сохраняется, распознавание видно и отменяется | 25-telegram-voice | автотест | `test/telegram-voice.test.ts` |
| NFR-25002 | Скачивается только известное содержимое | 25-telegram-voice | автотест | `test/speech.test.ts`, `test/telegram.test.ts` |
| FR-25003 | Услышанное показывается вместе с исходом | 25-telegram-voice | автотест | `test/telegram-voice.test.ts` |
| FR-25004 | Нераспознанное голосовое ничего не отправляет и называет причину | 25-telegram-voice | автотест | `test/telegram-voice.test.ts`, `test/speech.test.ts` |
| FR-25005 | Распознавание ставится и удаляется из раздела «Telegram» настроек | 25-telegram-voice | автотест + smoke | `test/speech.test.ts`, `scripts/smoke.mjs` |
